// Explicit URL policy for external navigation. Never pass an unparsed string
// from remote data directly to a navigation sink.
// Keep navigation requests bounded after URL normalization (including escaped Unicode).
const MAX_NAVIGATION_URL_BYTES = 16 * 1024;
const withinNavigationBudget = (value: string): boolean =>
  value.length <= MAX_NAVIGATION_URL_BYTES && new TextEncoder().encode(value).length <= MAX_NAVIGATION_URL_BYTES;
const unsafeCharacters = /[\u0000-\u0020\u007f\\]/;
export function parseAbsoluteWebUrl(input: unknown, allowHttp = false): URL | null {
  if (typeof input !== 'string' || !input || !withinNavigationBudget(input) || unsafeCharacters.test(input) || !/^https?:\/\/[^/]/i.test(input)) return null;
  try {
    const url = new URL(input);
    if (url.username || url.password || !withinNavigationBudget(url.href)) return null;
    if (url.protocol === 'https:' || (allowHttp && url.protocol === 'http:')) return url;
  } catch { /* malformed URL */ }
  return null;
}

export function safeChatLink(input: unknown): string | null {
  return parseAbsoluteWebUrl(input, true)?.href ?? null;
}

// Mirror the Daily provider's server-side room validation. The meeting
// access token must not be sent to a different host.
export function safeDailyJoinUrl(input: unknown): string | null {
  const url = parseAbsoluteWebUrl(input);
  if (!url || !/^[a-z0-9-]+\.daily\.co$/.test(url.hostname) || url.port || url.hash ||
      !/^\/spark-[a-f0-9]{32}$/.test(url.pathname)) return null;
  const tokens = url.searchParams.getAll('t');
  if (tokens.length !== 1 || !tokens[0] || tokens[0].length > 8192 ||
      [...url.searchParams.keys()].some(key => key !== 't')) return null;
  return url.href;
}

export function safeMessengerConnectUrl(input: unknown, messenger: 'telegram' | 'bale'): string | null {
  const url = parseAbsoluteWebUrl(input);
  const expectedOrigin = messenger === 'telegram' ? 'https://t.me' : 'https://ble.ir';
  if (!url || url.origin !== expectedOrigin || url.hash || !/^\/[A-Za-z0-9_]{3,32}$/.test(url.pathname)) return null;
  const tokens = url.searchParams.getAll('start');
  if (tokens.length !== 1 || !/^[A-Za-z0-9_-]{1,256}$/.test(tokens[0]) ||
      [...url.searchParams.keys()].some(key => key !== 'start')) return null;
  return url.href;
}

// Notification destinations must be ordinary same-origin web documents, not
// Blob URLs that happen to carry the same origin or untrusted protocol URLs.
export function safeSameOriginNavigationUrl(input: unknown, base: string): string | null {
  if (typeof input !== 'string' || !input || !withinNavigationBudget(input) || unsafeCharacters.test(input) || input.startsWith('//')) return null;
  try {
    const origin = new URL(base);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) return null;
    const url = new URL(input, origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.origin !== origin.origin || !withinNavigationBudget(url.href)) return null;
    return url.href;
  } catch { return null; }
}

// Construct one recipient only; never let a stored address create mailto
// query fields (bcc, subject, body) or additional recipients.
export function safeMailtoHref(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 254 || !/^[^@\s\u0000-\u0020\u007f<>()[\]\\,;:"?&#%]+@[^@\s\u0000-\u0020\u007f<>()[\]\\,;:"?&#%/]+$/.test(input)) return null;
  const [local, domain] = input.split('@');
  try {
    const host = new URL('https://' + domain);
    if (host.username || host.password || host.port || host.pathname !== '/' || host.search || host.hash) return null;
    return 'mailto:' + encodeURIComponent(local) + '@' + host.hostname;
  } catch { return null; }
}

// Accept a single dialable number with familiar visual separators only.
export function safeTelHref(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 64 || /[\u0000-\u001f\u007f]/.test(input)) return null;
  const digits = input.replace(/[۰-۹]/g, c => String(c.charCodeAt(0)-0x06f0))
    .replace(/[٠-٩]/g, c => String(c.charCodeAt(0)-0x0660)).replace(/[ ()-]/g, '');
  return /^\+?[0-9]{3,32}$/.test(digits) ? 'tel:' + digits : null;
}
