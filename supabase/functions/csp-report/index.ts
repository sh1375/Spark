import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";
import { normalizeLevel2, normalizeLevel3, type NormalizedReport } from "../_shared/cspReportPrivacy.ts";

// Public endpoint — browsers send CSP reports without Authorization headers.
// verify_jwt is false (set at deploy time).

// ── Limits ────────────────────────────────────────────────────────────────────
const MAX_BODY_BYTES = 65_536; // 64 KB — far more than any legitimate report needs
const MAX_REPORTS_PER_BATCH = 20; // cap Level-3 batches

// ── In-memory rate limiter (per origin, sliding 60-second window) ─────────────
// Each Edge Function instance is isolated, so this limits per-instance, not globally.
// It is sufficient to stop a single origin from flooding a single instance.
const rateLimitMap = new Map<string, number[]>();
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_PER_WINDOW = 60;
const RATE_MAX_ORIGINS = 10_000;
// Keep source addresses out of the per-instance cache. The key is ephemeral,
// non-exportable and is never persisted or shared with another worker.
const rateKeyPromise = crypto.subtle.importKey(
  "raw", crypto.getRandomValues(new Uint8Array(32)),
  { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
);
let nextRateSweep = 0;

async function rateIdentity(source: string): Promise<string> {
  try {
    const key = await rateKeyPromise;
    const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(source)));
    return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
  } catch {
    // Degraded mode is one shared rate bucket, never the clear source address.
    return "anonymous";
  }
}

function isRateLimited(origin: string): boolean {
  const now = Date.now();
  const cutoff = now - RATE_WINDOW_MS;
  // Retire expired counters on normal traffic, not only after capacity is full.
  if (now >= nextRateSweep || rateLimitMap.size >= RATE_MAX_ORIGINS) {
    for (const [key, values] of rateLimitMap) {
      if (values.every(t => t <= cutoff)) rateLimitMap.delete(key);
    }
    nextRateSweep = now + RATE_WINDOW_MS;
  }
  if (!rateLimitMap.has(origin) && rateLimitMap.size >= RATE_MAX_ORIGINS) return true;
  const timestamps = (rateLimitMap.get(origin) ?? []).filter(t => t > cutoff);
  if (timestamps.length >= RATE_MAX_PER_WINDOW) return true;
  timestamps.push(now);
  rateLimitMap.set(origin, timestamps);

  return false;
}

// ── Short-lived duplicate suppression ────────────────────────────────────────
// Browsers can emit the same violation on every repeated request. Persisting one
// identical report every few minutes is enough for diagnostics and prevents a
// single broken client/build from creating hundreds of thousands of rows.
const DEDUPE_WINDOW_MS = 5 * 60_000;
const DEDUPE_MAX_ENTRIES = 5_000;
const dedupeMap = new Map<string, number>();
let nextDedupeSweep = 0;

function reportClient() {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

function hasMinimumFields(r: NormalizedReport): boolean {
  // A legitimate CSP report always has at least one of these
  return !!(r.violated_directive || r.effective_directive || r.blocked_uri);
}

function reportFingerprint(r: NormalizedReport): string {
  return [
    r.effective_directive ?? r.violated_directive ?? "",
    r.blocked_uri ?? "",
    r.document_uri ?? "",
    r.source_file ?? "",
    r.line_number?.toString() ?? "",
    r.column_number?.toString() ?? "",
  ].join("\u001f");
}

function shouldPersistReport(r: NormalizedReport): boolean {
  const now = Date.now();
  const cutoff = now - DEDUPE_WINDOW_MS;

  if (now >= nextDedupeSweep || dedupeMap.size >= DEDUPE_MAX_ENTRIES) {
    for (const [key, lastPersistedAt] of dedupeMap) {
      if (lastPersistedAt <= cutoff) dedupeMap.delete(key);
    }
    nextDedupeSweep = now + DEDUPE_WINDOW_MS;
  }

  const fingerprint = reportFingerprint(r);
  const lastPersistedAt = dedupeMap.get(fingerprint);
  if (lastPersistedAt != null && lastPersistedAt > cutoff) return false;

  if (dedupeMap.size >= DEDUPE_MAX_ENTRIES && !dedupeMap.has(fingerprint)) {
    // Keep existing duplicate-suppression windows; a new distinct report still
    // faces the independent, authoritative shared database budget.
    return true;
  }
  dedupeMap.set(fingerprint, now);
  return true;
}

// ── Handler ───────────────────────────────────────────────────────────────────
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204 });
  if (req.method !== "POST") return new Response(null, { status: 405 });

  // Ingress overwrites X-Real-IP. The shared database budget below is authoritative.
  const forwarded = req.headers.get("x-real-ip") ?? "";
  const clientIp = /^[0-9a-f:.]{1,45}$/i.test(forwarded) ? forwarded : "unknown";
  if (isRateLimited(await rateIdentity(clientIp))) {
    return new Response(null, { status: 429 });
  }

  // Reject wrong content types early
  const ct = req.headers.get("content-type") ?? "";
  const [mediaType, ...params] = ct.split(";");
  const allowedTypes = ["application/csp-report", "application/reports+json", "application/json"];
  const charsets = params.filter(part => /^\s*charset\s*(?:=|$)/i.test(part));
  if (ct.length > 512 || !allowedTypes.includes(mediaType.trim().toLowerCase()) ||
      charsets.length > 1 || (charsets.length === 1 &&
        !/^\s*charset\s*=\s*(?:utf-8|"utf-8")\s*$/i.test(charsets[0]))) {
    return new Response(null, { status: 415 });
  }
  const declared = req.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > MAX_BODY_BYTES)) {
    return new Response(null, { status: 413 });
  }

  // Read body with size limit
  const reader = req.body?.getReader();
  if (!reader) return new Response(null, { status: 204 });

  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_BODY_BYTES) {
      void reader.cancel().catch(() => undefined);
      return new Response(null, { status: 413 });
    }
    bytes.set(value, totalBytes - value.byteLength);
  }

  let rawBody: unknown;
  try {
    rawBody = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, totalBytes)));
  } catch {
    return new Response(null, { status: 204 }); // silent — don't alarm browsers
  }

  // ── Normalise ─────────────────────────────────────────────────────────────
  const pending: NormalizedReport[] = [];

  if (Array.isArray(rawBody)) {
    // Level 3 report-to format
    const batch = rawBody.slice(0, MAX_REPORTS_PER_BATCH);
    for (const entry of batch as unknown[]) {
      if (
        typeof entry === "object" &&
        entry !== null &&
        (entry as any).type === "csp-violation" &&
        typeof (entry as any).body === "object" &&
        (entry as any).body !== null
      ) {
        const raw = (entry as any).body as Record<string, unknown>;
        const normalized = normalizeLevel3(raw);
        if (hasMinimumFields(normalized)) {
          pending.push(normalized);
        }
      }
    }
  } else if (typeof rawBody === "object" && rawBody !== null) {
    // Level 2 report-uri format
    const obj = rawBody as Record<string, unknown>;
    const inner = obj["csp-report"];
    const source = (typeof inner === "object" && inner !== null)
      ? (inner as Record<string, unknown>)
      : obj;
    const normalized = normalizeLevel2(source);
    if (hasMinimumFields(normalized)) {
      pending.push(normalized);
    }
  }

  if (pending.length === 0) return new Response(null, { status: 204 });

  // Suppress identical reports for a short window. Continuous violations are
  // still sampled periodically, so first_seen/last_seen diagnostics remain useful.
  const persistable = pending.filter(shouldPersistReport);
  if (persistable.length === 0) return new Response(null, { status: 204 });

  // ── Persist ───────────────────────────────────────────────────────────────
  const supabase = reportClient();
  // Only the normalized fields are sent; the narrowly scoped database RPC
  // independently validates and atomically claims shared budget + inserts.
  const { error } = await supabase.rpc("spark_submit_csp_reports_v1", {
    p_reports: persistable,
  }).abortSignal(AbortSignal.timeout(3000));

  if (error) console.error("[csp-report] DB submission failed");

  // Always 204 — never let a DB error cause the browser to retry.
  return new Response(null, { status: 204 });
});
