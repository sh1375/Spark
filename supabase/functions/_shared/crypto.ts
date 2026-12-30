import { createHash, timingSafeEqual } from "node:crypto";

export async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(message));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function timingSafeCompare(a: string, b: string): boolean {
  // Compare fixed-length digests with the runtime's native constant-time
  // primitive. UTF-16LE preserves the exact JavaScript string code units.
  const da = createHash("sha256").update(a, "utf16le").digest();
  const db = createHash("sha256").update(b, "utf16le").digest();
  try {
    return timingSafeEqual(da, db);
  } finally {
    da.fill(0);
    db.fill(0);
  }
}
