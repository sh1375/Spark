// Accept only normal web navigation. HTTP is allowed only for the current
// air-gapped origin; HTTPS links may be hosted on the approved Storage service.
export function safeAttachmentUrl(input: unknown, base: string): string | null {
  if (typeof input !== "string" || !input || /[\u0000-\u0020\u007f]/.test(input)) return null;
  try {
    const origin = new URL(base);
    const url = new URL(input, origin);
    if (url.username || url.password) return null;
    if (url.protocol === "https:" || (url.protocol === "http:" && url.origin === origin.origin)) return url.href;
  } catch { /* invalid link */ }
  return null;
}
