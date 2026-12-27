import fs from 'node:fs';
import { Buffer } from 'node:buffer';

export const SCOPED_ROLE = 'spark_avatar_worker';

export function exactHttpsOrigin(raw) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash || raw.replace(/\/$/, '') !== url.origin) {
    throw new Error('Avatar service requires an exact HTTPS origin');
  }
  return url.origin;
}

// The API gateway verifies the signature. These checks only prevent accidentally
// sending an expired or broad service credential. No signing key enters the worker.
export function readScopedToken(path, now = Math.floor(Date.now()/1000)) {
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.uid !== 0 || (st.mode & 0o777) !== 0o640 || st.size > 4096) {
      throw new Error('Unsafe avatar token file');
    }
    const token = fs.readFileSync(fd, 'utf8').trim();
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) throw new Error('Invalid scoped token');
    const [head, payload] = token.split('.').slice(0,2).map(v => {
      // Only decode the first two fields; signature content remains opaque.
      try { return JSON.parse(Buffer.from(v, 'base64url').toString('utf8')); } catch { return null; }
    });
    if (head?.alg !== 'HS256' || payload?.role !== SCOPED_ROLE || payload?.iss !== 'supabase' ||
        payload?.aud !== 'authenticated' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(payload?.sub||'') ||
        !/^[0-9a-f]{32}$/.test(payload?.jti||'') ||
        !Number.isSafeInteger(payload.exp) || !Number.isSafeInteger(payload.iat) ||
        payload.iat > now + 5 || payload.exp <= now || payload.exp <= payload.iat || payload.exp > payload.iat + 300) {
      throw new Error('Avatar service token expired or has unexpected scope');
    }
    return token;
  } finally { fs.closeSync(fd); }
}

export function scopedClientOptions(env) {
  if (!env.SPARK_AVATAR_SCOPED_TOKEN_FILE) return null;
  if (env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Shared service_role key forbidden in scoped avatar worker');
  const origin = exactHttpsOrigin(env.SUPABASE_URL);
  const apiKey = env.SUPABASE_ANON_KEY;
  let anon = false;
  if (typeof apiKey === 'string' && apiKey.length <= 4096) {
    try { anon = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(apiKey) && JSON.parse(Buffer.from(apiKey.split('.')[1], 'base64url').toString('utf8')).role === 'anon'; } catch { /* reject */ }
  }
  if (!anon) throw new Error('Existing public anon JWT required for avatar worker');
  // Require a valid token before declaring the configuration ready. Re-read the
  // atomic token file before each request so rotation needs no restart.
  readScopedToken(env.SPARK_AVATAR_SCOPED_TOKEN_FILE);
  const fetcher = async (input, init = {}) => {
    const target = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (target.origin !== origin || target.username || target.password) throw new Error('Avatar API origin mismatch');
    return fetch(input, {...init, redirect: 'error'});
  };
  return { origin, apiKey, options: {
    accessToken: async () => readScopedToken(env.SPARK_AVATAR_SCOPED_TOKEN_FILE),
    global: { fetch: fetcher },
  }};
}
