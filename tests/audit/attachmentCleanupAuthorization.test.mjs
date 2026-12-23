import { withCors } from "../../supabase/functions/_shared/cors.ts";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

const source = readFileSync(new URL('../../supabase/functions/minutes-attachment-cleanup/index.ts', import.meta.url), 'utf8');
const code = stripTypeScriptTypes(source.replace(/^import\s+(?:(?!;)[\s\S])*?;\s*/gm, ''));

async function invoke({ authorized, profile, profileError = null }) {
  const calls = [];
  let handler;
  const admin = {
    from(table) {
      calls.push(table);
      assert.equal(table, 'profiles');
      const query = {
        select() { return query; },
        eq(key, value) {
          assert.equal(key, 'user_id');
          assert.equal(value, 'synthetic-user');
          return query;
        },
        async maybeSingle() { return { data: profile, error: profileError }; },
      };
      return query;
    },
    async rpc(name) {
      calls.push(name);
      assert.equal(name, 'claim_stale_minutes_attachments_service');
      return { data: [], error: null };
    },
    get storage() { throw new Error('Storage must not be accessed in these cases'); },
  };
  vm.runInNewContext(code, { withCors,
    Request, Response,
    Deno: { serve(fn) { handler = fn; }, env: { get() { return 'synthetic'; } } },
    createClient() { calls.push('admin-client'); return admin; },
    async requireFullAuthAccess() {
      calls.push('auth-gate');
      return authorized ? { ok: true, userId: 'synthetic-user' } : { ok: false };
    },
    deniedResponse() { return new Response(null, { status: 403 }); },
  }, { timeout: 1000 });
  const result = await handler(new Request('https://example.invalid/cleanup', { method: 'POST', body: '{}' }));
  return [result.status, calls];
}

test('rejected authorization halts before even constructing a service client', async () => {
  assert.deepEqual(await invoke({ authorized: false }), [403, ['auth-gate']]);
});

test('ordinary, inactive and unavailable profiles cannot claim cleanup work', async () => {
  const cases = [
    { profile: { is_active: true, is_admin: false } },
    { profile: { is_active: false, is_admin: true } },
    { profile: null },
    { profile: { is_active: true, is_admin: true }, profileError: new Error('synthetic lookup failure') },
  ];
  for (const fixture of cases) {
    assert.deepEqual(await invoke({ authorized: true, ...fixture }), [403, ['auth-gate', 'admin-client', 'profiles']]);
  }
});

test('active administrator traverses both gates before claiming an empty synthetic queue', async () => {
  assert.deepEqual(await invoke({ authorized: true, profile: { is_active: true, is_admin: true } }), [
    200, ['auth-gate', 'admin-client', 'profiles', 'claim_stale_minutes_attachments_service'],
  ]);
});
