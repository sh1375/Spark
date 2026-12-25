// Explicit URL policy for external navigation. Never pass an unparsed string
// from remote data directly to a navigation sink.
const unsafeCharacters = /[\u0000-\u0020\u007f\\]/;
export function parseAbsoluteWebUrl(input: unknown, allowHttp = false): URL | null {
  if (typeof input !== 'string' || !input || unsafeCharacters.test(input) || !/^https?:\/\/[^/]/i.test(input)) return null;
  try {
    const url = new URL(input);
    if (url.username || url.password) return null;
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
