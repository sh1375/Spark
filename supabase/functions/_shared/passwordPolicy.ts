import { isContextPassword } from "./contextPasswords.ts";
import { commonPasswords } from "./commonPasswords.ts";

const blocked = new Set<string>(commonPasswords);
// Count Unicode code points; match the generation-aware Argon2id Auth image.
// Do not change the credential itself and do not send it to an external service.
export function validPassword(value: unknown): value is string {
  return typeof value === "string" && Array.from(value).length >= 8 &&
    Array.from(value).length <= 256 && new TextEncoder().encode(value).length <= 1024 && !blocked.has(value) && !isContextPassword(value);
}

// Deliberately unusable for sign-in. Activation uses the expiring recovery
// challenge issued to the verified phone, never a password in the spreadsheet.
export function bootstrapPassword(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)),
    byte => byte.toString(16).padStart(2, "0")).join("");
}
