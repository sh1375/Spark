// Small JSON command payloads only. Enforce the limit on actual bytes before parsing.
export type BusinessJsonResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; status: 400 | 413 | 415; error: string };

export async function boundedBusinessJson(req: Request | Response, maxBytes = 4096): Promise<BusinessJsonResult> {
  const contentType = req.headers.get("content-type") ?? "";
  if (contentType.length > 512) return { ok: false, status: 415, error: "unsupported_media_type" };
  const [type, ...parameters] = contentType.split(";");
  if (type.trim().toLowerCase() !== "application/json") {
    return { ok: false, status: 415, error: "unsupported_media_type" };
  }
  // JSON inputs use UTF-8 end-to-end. Reject contradictory or duplicated
  // declarations instead of letting different consumers infer encodings.
  const charsets = parameters.filter(part => /^\s*charset\s*(?:=|$)/i.test(part));
  if (charsets.length > 1 || (charsets.length === 1 &&
      !/^\s*charset\s*=\s*(?:utf-8|"utf-8")\s*$/i.test(charsets[0]))) {
    return { ok: false, status: 415, error: "unsupported_media_type" };
  }
  const declared = req.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBytes)) {
    return { ok: false, status: 413, error: "body_too_large" };
  }
  if (!req.body) return { ok: false, status: 400, error: "invalid_body" };
  const reader = req.body.getReader();
  try {
    const bytes = new Uint8Array(maxBytes);
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > maxBytes - total) {
        void reader.cancel().catch(() => undefined);
        return { ok: false, status: 413, error: "body_too_large" };
      }
      bytes.set(value, total);
      total += value.byteLength;
    }
    const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, total)));
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return { ok: false, status: 400, error: "invalid_body" };
    }
    return { ok: true, value: value as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, error: "invalid_body" };
  } finally {
    reader.releaseLock();
  }
}
