// Explicit operator-managed HTTPS origins. Never infer trust from database or
// request data: the allowlist is configured separately at deployment.
// Paths are checked by the specific caller. URL components containing userinfo,
// queries or fragments are rejected before credentials are attached.
const outboundUrlLimit = 8192;
function checkedUrl(value: string, errorCode: string): URL {
  // Reject oversized or ambiguous URL inputs before building a request.
  if (typeof value !== "string" || value.length > outboundUrlLimit ||
      /[\u0000-\u0020\u007f\\]/.test(value) ||
      new TextEncoder().encode(value).length > outboundUrlLimit) {
    throw new Error(errorCode);
  }
  let url: URL;
  try { url = new URL(value); } catch { throw new Error(errorCode); }
  if (new TextEncoder().encode(url.href).length > outboundUrlLimit) {
    throw new Error(errorCode);
  }
  return url;
}
export function allowedOutboundOrigin(value: string, configured: string, allowedPaths: readonly string[] = ["/"]): URL {
  const url = checkedUrl(value, "OUTBOUND_ENDPOINT_INVALID");
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !allowedPaths.includes(url.pathname)) {
    throw new Error("OUTBOUND_ENDPOINT_INVALID");
  }
  const origins = new Set(configured.split(",").map(x => x.trim()).filter(Boolean).map(x => {
    const allowed = checkedUrl(x, "OUTBOUND_ALLOWLIST_INVALID");
    if (allowed.protocol !== "https:" || allowed.username || allowed.password || allowed.search || allowed.hash || allowed.pathname !== "/" || allowed.hostname.includes("*")) {
      throw new Error("OUTBOUND_ALLOWLIST_INVALID");
    }
    return allowed.origin;
  }));
  if (!origins.has(url.origin)) throw new Error("OUTBOUND_ORIGIN_NOT_ALLOWED");
  return url;
}
