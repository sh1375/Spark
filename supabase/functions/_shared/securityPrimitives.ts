export interface JwtClaims {
  session_id?: string;
  aal?: string;
  [key: string]: unknown;
}

// Parsing is not verification. Callers must still validate the signed access
// token against the trusted issuer before treating any claim as authoritative.
export function decodeJwtClaims(token: string): JwtClaims | null {
  if (typeof token !== "string" || token.length > 32768) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
  try {
    const encoded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = encoded.padEnd(encoded.length + ((4 - encoded.length % 4) % 4), "=");
    const bytes = Uint8Array.from(atob(padded), ch => ch.charCodeAt(0));
    const claims: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return claims !== null && typeof claims === "object" && !Array.isArray(claims)
      ? claims as JwtClaims : null;
  } catch {
    return null;
  }
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
