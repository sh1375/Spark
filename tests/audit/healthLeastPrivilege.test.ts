import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('public health uses only anonymous credential and fixed boolean database probe', async () => {
  const priorFetch = globalThis.fetch;
  const seen: Array<{url:string; options?: RequestInit}> = [];
  const env = new Set<string>();
  let handler: (request: Request) => Promise<Response>;
  Object.assign(globalThis, {
    Deno: {
      env: { get: (name: string) => {
        env.add(name);
        if (name === 'SUPABASE_URL') return 'https://fixture.invalid';
        if (name === 'SUPABASE_ANON_KEY') return 'synthetic-anon';
        return undefined;
      }},
      serve: (fn: typeof handler) => { handler=fn; },
    },
  });
  let databaseResponse: unknown = true;
  try {
    globalThis.fetch = async (url, options) => {
      seen.push({url:String(url),options});
      return String(url).endsWith('/rpc/spark_database_health_v1') ? Response.json(databaseResponse) : new Response('synthetic');
    };
    await import('../../supabase/functions/spark-health/index.ts');
    const result = await handler!(new Request('https://fixture.invalid/health'));
    assert.equal(result.status, 200);
    const payload = await result.json();
    assert.equal(payload.ok, true);
    assert.deepEqual(Object.keys(payload.checks).sort(), ['auth','database','storage']);
    assert.deepEqual(seen.map(call => call.url).sort(),[
      'https://fixture.invalid/auth/v1/health','https://fixture.invalid/rest/v1/rpc/spark_database_health_v1','https://fixture.invalid/storage/v1/status',
    ]);
    for (const call of seen) {
      const h = new Headers(call.options?.headers);
      assert.equal(h.get('apikey'),'synthetic-anon');
      assert.equal(h.get('authorization'),'Bearer synthetic-anon');
      assert.equal(call.options?.redirect,'error');
    }
    assert.equal(env.has('SUPABASE_SERVICE_ROLE_KEY'),false);
    // New cache instance: reject a successful HTTP status with a non-boolean
    // body, without exposing upstream details in the public health JSON.
    databaseResponse = ['synthetic private body'];
    await import(new URL('../../supabase/functions/spark-health/index.ts?negative', import.meta.url).href);
    const negative = await handler!(new Request('https://fixture.invalid/health'));
    assert.equal(negative.status,503);
    const bad = await negative.json();
    assert.equal(bad.checks.database.ok,false);
    assert.ok(!JSON.stringify(bad).includes('synthetic'));
    const router = readFileSync('deploy/spark-cli/edge-main/index.ts','utf8');
    const scope = router.match(/"spark-health":(\[[^\n]*?\]),/)?.[1];
    assert.ok(scope && JSON.parse(scope).includes('SUPABASE_ANON_KEY'));
    assert.ok(scope && !JSON.parse(scope).includes('SUPABASE_SERVICE_ROLE_KEY'));
  } finally {
    globalThis.fetch=priorFetch;
    Reflect.deleteProperty(globalThis,'Deno');
  }
});
