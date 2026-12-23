import { withCors } from "../../supabase/functions/_shared/cors.ts";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

function load(file, bindings = {}, exportName = '') {
  let handler;
  const source = readFileSync(new URL('../../supabase/functions/' + file, import.meta.url), 'utf8');
  assert.match(source, /import /);
  const code = stripTypeScriptTypes(
    source.replace(/^import\s+(?:(?!;)[\s\S])*?;\s*/gm, '').replace(/^export /gm, '')
  );
  const env = { get() { return ''; } };
  const exposed = vm.runInNewContext(code + (exportName ? '\n' + exportName : ''), { withCors,
    Request, Response, URL, Intl, Deno: { env, serve(fn) { handler = fn; } }, ...bindings,
  }, { timeout: 1000 });
  return exportName ? exposed : handler;
}
const post = (body = {}, headers = {}) => new Request('https://spark.example.invalid/', {
  method: 'POST', body: JSON.stringify(body), headers,
});

test('Bale handler denies before reading body, creating a service client or delivering', async () => {
  const calls = [];
  const handler = load('send-bale-message/index.ts', {
    async requireFullAuthAccess() { calls.push('auth'); return { ok: false }; },
    deniedResponse: () => new Response(null, { status: 403 }),
    createClient() { throw new Error('unexpected service client'); },
    deliverBaleNotification() { throw new Error('unexpected delivery'); },
  });
  const req = post();
  assert.equal((await handler(req)).status, 403);
  assert.equal(req.bodyUsed, false);
  assert.deepEqual(calls, ['auth']);
});

test('password reset configuration only reads public origins before authorization', async () => {
  const calls = [];
  const withOrigin = { Origin: 'https://spark.example.invalid' };
  const handler = load('check-phone-password-reset-runtime/index.ts', {
    createClient() {
      return {
        async rpc(name) {
          calls.push(name);
          assert.equal(name, 'get_phone_auth_config');
          return { data: { allowed_origins: [withOrigin.Origin] } };
        },
        from() { throw new Error('unexpected protected read or write'); },
      };
    },
    async requireFullAuthAccess() { calls.push('auth'); return { ok: false }; },
  });
  assert.equal((await handler(post({}, withOrigin))).status, 403);
  assert.deepEqual(calls, ['get_phone_auth_config', 'auth']);
});

test('daily report helper denies inactive and ordinary profiles, accepts an active administrator', async () => {
  for (const [profile, expected] of [
    [{ is_active: false, is_admin: true }, null],
    [{ is_active: true, is_admin: false }, null],
    [{ is_active: true, is_admin: true }, 'admin'],
  ]) {
    const calls = [];
    const authorize = load('send-daily-meetings/dailyReportSupport.ts', {
      async requireFullAuthAccess() { calls.push('auth'); return { ok: true, userId: 'fixture' }; },
      createClient() {
        calls.push('service-client');
        const q = {
          select() { return q; },
          eq(key, value) { assert.equal(key, 'user_id'); assert.equal(value, 'fixture'); return q; },
          async maybeSingle() { return { data: profile }; },
        };
        return { from(name) { assert.equal(name, 'profiles'); return q; } };
      },
    }, 'authorize');
    const req = post({}, { Authorization: 'Bearer fixture' });
    assert.equal(await authorize(req, null), expected);
    assert.deepEqual(calls, ['auth', 'service-client']);
  }
});

test('retired OTP handler rejects requests and never enables CORS for unlisted origins', async () => {
  const calls = [];
  const allowed = 'https://spark.example.invalid';
  const handler = load('_shared/retiredPhoneLoginRoute.ts', {
    createServiceRoleClient: () => ({
      async rpc(name) {
        calls.push(name);
        assert.equal(name, 'get_phone_auth_config');
        return { data: { allowed_origins: [allowed] } };
      },
    }),
  }, 'retiredPhoneLoginRoute');
  const denied = await handler(post({}, { Origin: 'https://other.example.invalid' }));
  assert.equal(denied.status, 410);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);
  assert.deepEqual(await denied.json(), { error: 'LOGIN_ROUTE_REPLACED' });
  const allowedOrigin = await handler(post({}, { Origin: allowed }));
  assert.equal(allowedOrigin.status, 410);
  assert.equal(allowedOrigin.headers.get('Access-Control-Allow-Origin'), allowed);
  const disallowedMethod = await handler(new Request(allowed));
  assert.equal(disallowedMethod.status, 405);
  assert.deepEqual(calls, ['get_phone_auth_config', 'get_phone_auth_config', 'get_phone_auth_config']);
});
