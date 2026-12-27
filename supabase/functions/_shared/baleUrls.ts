// Keep provider credentials and methods inside a fixed HTTPS origin. A token
// is a single path component; reject separators, escapes and control characters.
const BALE_METHODS = new Set([
  "getMe", "getWebhookInfo", "setWebhook", "deleteWebhook", "getUpdates", "sendMessage",
]);

export function baleBotApiUrl(rawToken: unknown, method: unknown): string | null {
  if (typeof rawToken !== "string" || rawToken.length > 256 ||
      typeof method !== "string" || !BALE_METHODS.has(method)) return null;
  const token = rawToken.trim().replace(/^bot/i, "");
  if (!/^[A-Za-z0-9_:-]{1,253}$/.test(token) || !/[A-Za-z0-9]/.test(token)) return null;
  const url = new URL("https://tapi.bale.ai");
  // Colon is the provider's token separator, not a URL path separator.
  url.pathname = "/bot" + encodeURIComponent(token).replaceAll("%3A", ":") + "/" + method;
  return url.href;
}
