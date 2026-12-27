import { allowedOutboundOrigin } from "../_shared/outboundOriginPolicy.ts";
export const ranges = {
  temperature: [0, 2],
  top_p: [0.01, 1],
  output: [32, 32768],
  context: [1024, 524288],
  history: [0, 20],
  timeout: [3, 240],
  daily: [1, 1000000000],
  monthly: [1, 2000000000],
  requests: [1, 1000000],
  rpm: [1, 10000],
  server_daily: [1, 1000000000000],
  server_rpm: [1, 100000],
  concurrency: [1, 512],
} as const;

export function endpoint(provider: string, value: string, offlineOrigins = '') {
  if (provider === 'openai') return 'https://api.openai.com/v1/chat/completions';
  if (provider === 'groq') return 'https://api.groq.com/openai/v1/chat/completions';
  if (provider !== 'offline') throw Error('provider');
  const url = new URL(value);
  // Literal RFC1918 addresses only. No DNS resolution, arbitrary paths or redirects.
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname) ||
    !/^\d+\.\d+\.\d+\.\d+$/.test(url.hostname) ||
    !/^\/(v1(\/chat\/completions)?\/?)?$/.test(url.pathname)
  )
    throw Error('endpoint');
  allowedOutboundOrigin(url.origin, offlineOrigins);
  return url.origin + '/v1/chat/completions';
}

export function validate(data: Record<string, unknown>, override = false, offlineOrigins = '') {
  const clean: Record<string, unknown> = {};
  for (const [k, [min, max]] of Object.entries(ranges)) {
    if (override && !['daily', 'monthly', 'requests', 'rpm'].includes(k)) continue;
    const n = data[k];
    if (
      typeof n !== 'number' ||
      !Number.isFinite(n) ||
      n < min ||
      n > max ||
      (!['temperature', 'top_p'].includes(k) && !Number.isInteger(n))
    )
      throw Error(k);
    clean[k] = n;
  }
  if (override) {
    if (typeof data.blocked !== 'boolean') throw Error('blocked');
    return { ...clean, blocked: data.blocked };
  }
  const { provider, model, days, start, end, enabled, memory, json_mode } = data;
  if (
    typeof model !== 'string' ||
    !model.trim() ||
    model.length > 200 ||
    !Array.isArray(days) ||
    !days.length ||
    days.length > 7 ||
    !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) ||
    ![start, end].every((t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t)) ||
    ![enabled, memory, json_mode].every((v) => typeof v === 'boolean') ||
    Number(data.output) >= Number(data.context)
  )
    throw Error('settings');
  if (typeof provider !== 'string') throw Error('provider');
  const url = endpoint(provider, String(data.endpoint), offlineOrigins);
  return {
    ...clean,
    provider,
    model: model.trim(),
    days,
    start,
    end,
    enabled,
    memory,
    json_mode,
    endpoint: provider === 'offline' ? url : '',
  };
}
