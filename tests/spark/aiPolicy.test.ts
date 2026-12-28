import test from 'node:test';
import assert from 'node:assert/strict';
import { endpoint, validate } from '../../supabase/functions/spark-ai/policy.ts';
import { isKnownSparkPath } from '../../src/app/navigation/rootPath.ts';

test('health page is a public root route, no wildcard children', () => {
  assert.ok(isKnownSparkPath('/healthcheck/'));
  assert.equal(isKnownSparkPath('/healthcheck/admin'), false);
});
test('offline endpoints use a fixed HTTPS chat route on explicitly allowed private addresses only', () => {
  for (const suffix of ['', '/v1', '/v1/', '/v1/chat/completions']) {
    assert.equal(
      endpoint('offline', 'https://192.168.10.8:1235' + suffix, 'https://192.168.10.8:1235'),
      'https://192.168.10.8:1235/v1/chat/completions',
    );
  }
  for (const v of [
    'https://example.com',
    'http://192.168.10.8:1235',
    'https://192.168.10.9:1235',
    'https://192.168.10.8:1236',
    'https://192.168.10.8:1235/admin',
    'https://192.168.10.8:1235/?x=1',
    'http://127.0.0.1',
    'http://172.32.0.1',
    'http://169.254.169.254',
    'http://10.0.0.1.example.org',
    'http://10.2.3.4/admin',
    'http://user@10.0.0.1',
    'http://192.168.0.1/?x=1',
  ]) {
    assert.throws(() => endpoint('offline', v, 'https://192.168.10.8:1235'));
  }
});
test('per-user limits cannot override global settings or accept invalid numbers', () => {
  const limits = { daily: 10000, monthly: 20000, requests: 20, rpm: 10, blocked: false };
  assert.deepEqual(validate({ ...limits, server_daily: 1, endpoint: 'ignored' }, true), limits);
  for (const rpm of [0, 1.5, NaN, '12']) assert.throws(() => validate({ ...limits, rpm }, true));
});
test('health checks return 503 on a broken dependency and never disclose its body', async () => {
  const oldFetch = globalThis.fetch;
  let handler: (request: Request) => Promise<Response>;
  Object.assign(globalThis, {
    Deno: {
      env: { get: () => 'https://test.invalid' },
      serve: (fn: typeof handler) => {
        handler = fn;
      },
    },
  });
  globalThis.fetch = async (url) =>
    String(url).endsWith('/status') ? new Response('private diagnostic', { status: 500 }) : Response.json(true);
  try {
    await import('../../supabase/functions/spark-health/index.ts');
    const res = await handler!(new Request('https://test.invalid'));
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.checks.storage.ok, false);
    assert.equal(body.checks.database.ok, true);
    assert.ok(!JSON.stringify(body).includes('private diagnostic'));
  } finally {
    globalThis.fetch = oldFetch;
    Reflect.deleteProperty(globalThis, 'Deno');
  }
});
