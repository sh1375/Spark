import { createHash, timingSafeEqual } from "node:crypto";

export async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const keyBytes = enc.encode(key);
  const messageBytes = enc.encode(message);
  try {
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      keyBytes,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    keyBytes.fill(0);
    const signature = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, messageBytes));
    try {
      return Array.from(signature).map((b) => b.toString(16).padStart(2, "0")).join("");
    } finally {
      signature.fill(0);
    }
  } finally {
    // Limit the lifetime of copies under our control. JavaScript strings and the
    // runtime's internal key storage cannot be guaranteed to be erased here.
    keyBytes.fill(0);
    messageBytes.fill(0);
  }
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
