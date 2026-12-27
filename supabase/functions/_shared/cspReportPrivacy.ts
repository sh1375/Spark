const STRING_FIELD_MAX = 2_048;
// ── Helpers ───────────────────────────────────────────────────────────────────
// Unauthenticated CSP reports are untrusted telemetry. Never persist URLs with
// paths, query strings, userinfo, fragments, inline samples or arbitrary fields.
// Paths can contain identifiers and credentials just as query strings can.
const SPECIAL_SOURCE = new Set(["inline", "eval", "wasm-eval", "self", "none", "data", "blob", "about", "data:", "blob:", "about:"]);
function cap(v: unknown): string | null {
  if (typeof v !== "string" || v.length > STRING_FIELD_MAX) return null;
  const s = v.trim();
  return s === "enforce" || s === "report" ? s : null;
}

function capInt(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 2147483647 ? v : null;
}

function normalizeUrlLike(v: unknown): string | null {
  if (typeof v !== "string" || v.length > STRING_FIELD_MAX) return null;
  const s = v.trim().toLowerCase();
  if (SPECIAL_SOURCE.has(s)) return s;
  try {
    const url = new URL(v);
    if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return null;
    return url.origin;
  } catch {
    return null;
  }
}
function normalizeDirective(v: unknown): string | null {
  // CSP2 violated-directive can append source expressions containing nonces.
  if (typeof v !== "string" || v.length > STRING_FIELD_MAX) return null;
  const directive = v.trim().split(/\s+/)[0].toLowerCase();
  return /^(default|script|style|img|font|connect|media|object|frame|child|worker|manifest|prefetch|fenced-frame)-(src|src-elem|src-attr)$/.test(directive) || ["base-uri","form-action","frame-ancestors","sandbox","trusted-types","require-trusted-types-for","upgrade-insecure-requests","block-all-mixed-content","navigate-to"].includes(directive) ? directive : null;
}

export type NormalizedReport = {
  document_uri: string | null;
  referrer: string | null;
  blocked_uri: string | null;
  violated_directive: string | null;
  effective_directive: string | null;
  original_policy: string | null;
  disposition: string | null;
  status_code: number | null;
  source_file: string | null;
  line_number: number | null;
  column_number: number | null;
};


export function normalizeLevel2(r: Record<string, unknown>): NormalizedReport {
  return {
    document_uri:        normalizeUrlLike(r["document-uri"]        ?? r["documentURI"]),
    referrer:            normalizeUrlLike(r["referrer"]),
    blocked_uri:         normalizeUrlLike(r["blocked-uri"]          ?? r["blockedURI"]),
    violated_directive:  normalizeDirective(r["violated-directive"]   ?? r["violatedDirective"]),
    effective_directive: normalizeDirective(r["effective-directive"]  ?? r["effectiveDirective"]),
    original_policy:     null,
    disposition:         cap(r["disposition"]),
    status_code:         capInt(r["status-code"]       ?? r["statusCode"]),
    source_file:         normalizeUrlLike(r["source-file"]          ?? r["sourceFile"]),
    line_number:         capInt(r["line-number"]       ?? r["lineNumber"]),
    column_number:       capInt(r["column-number"]     ?? r["columnNumber"]),
  };
}

export function normalizeLevel3(b: Record<string, unknown>): NormalizedReport {
  return {
    document_uri:        normalizeUrlLike(b["documentURL"]          ?? b["documentUri"]),
    referrer:            normalizeUrlLike(b["referrer"]),
    blocked_uri:         normalizeUrlLike(b["blockedURL"]           ?? b["blockedUri"]),
    violated_directive:  normalizeDirective(b["violatedDirective"]),
    effective_directive: normalizeDirective(b["effectiveDirective"]),
    original_policy:     null,
    disposition:         cap(b["disposition"]),
    status_code:         capInt(b["statusCode"]        ?? b["status"]),
    source_file:         normalizeUrlLike(b["sourceFile"]),
    line_number:         capInt(b["lineNumber"]),
    column_number:       capInt(b["columnNumber"]),
  };
}

