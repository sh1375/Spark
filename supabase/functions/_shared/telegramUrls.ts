// Telegram bot credentials and action names are each one URL path component.
// Preserve the documented token's colon delimiter; reject all separators that
// could change the path/query/fragment. No caller-supplied host is accepted.
const API_METHODS = new Set([
  'getMe', 'getWebhookInfo', 'setWebhook', 'deleteWebhook',
  'getUpdates', 'sendMessage', 'sendPhoto',
]);

export function telegramBotApiUrl(rawToken: unknown, method: unknown): string | null {
  if (typeof rawToken !== 'string' || rawToken.length > 256 ||
      typeof method !== 'string' || !API_METHODS.has(method)) return null;
  const token = rawToken.trim().replace(/^bot/i, '');
  const match = /^([0-9]{1,20}):([A-Za-z0-9_-]{20,128})$/.exec(token);
  if (!match) return null;
  const url = new URL('https://api.telegram.org');
  url.pathname = '/bot' + encodeURIComponent(match[1]) + ':' +
    encodeURIComponent(match[2]) + '/' + encodeURIComponent(method);
  return url.href;
}

export function telegramConnectUrl(rawUsername: unknown, token: unknown): string | null {
  if (typeof rawUsername !== 'string' || typeof token !== 'string') return null;
  const username = rawUsername.trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9_]{3,32}$/.test(username) || !/^[A-Za-z0-9_-]{1,64}$/.test(token)) return null;
  const url = new URL('https://t.me');
  url.pathname = '/' + encodeURIComponent(username);
  url.searchParams.set('start', token);
  return url.href;
}
