// Version 1 of the low-entropy OTP storage digest. The challenge UUID is
// generated independently using crypto.randomUUID(); it supplies a per-challenge
// random salt (well over 32 bits). The existing pepper remains server-only.
// A fixed 256-bit hex result preserves the existing SQL RPC comparison contract.
const encoder = new TextEncoder();
export const OTP_PBKDF2_ITERATIONS = 600_000;
export const MAX_OOB_TTL_SECONDS = 600;
export function isOtpChallengeId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
export function cappedOtpExpiry(value: unknown, now = Date.now()): string {
  const expiry = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(expiry) || expiry <= now) throw new Error("INVALID_OTP_EXPIRY");
  return new Date(Math.min(expiry, now + MAX_OOB_TTL_SECONDS * 1000)).toISOString();
}
export async function hashStoredOtp(pepper: string, challengeId: string, context: string, code: string): Promise<string> {
  if (!pepper || !isOtpChallengeId(challengeId) || !/^\d{6}$/.test(code)) throw new Error("INVALID_OTP_HASH_INPUT");
  const salt = await crypto.subtle.digest("SHA-256", encoder.encode(JSON.stringify(["spark-otp-pbkdf2-v1", challengeId.toLowerCase(), context])));
  const hmac = await crypto.subtle.importKey("raw", encoder.encode(pepper), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const material = new Uint8Array(await crypto.subtle.sign("HMAC", hmac, encoder.encode(JSON.stringify(["spark-otp-pbkdf2-v1", context, code]))));
  try {
    const key = await crypto.subtle.importKey("raw", material, "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: OTP_PBKDF2_ITERATIONS, hash: "SHA-256" }, key, 256);
    return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, "0")).join("");
  } finally { material.fill(0); }
}
export function randomUnusableOtpDigest(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
}
