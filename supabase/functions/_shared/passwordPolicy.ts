// Count Unicode code points. Never normalize a credential.
export function validPassword(value: unknown): value is string {
  return typeof value === "string" && Array.from(value).length >= 8;
}

// Deliberately unusable for sign-in. Activation uses the expiring recovery
// challenge issued to the verified phone, never a password in the spreadsheet.
export function bootstrapPassword(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)),
    byte => byte.toString(16).padStart(2, "0")).join("");
}
