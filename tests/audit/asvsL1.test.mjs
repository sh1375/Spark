import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, globSync } from 'node:fs';
import { transform } from 'esbuild';
import vm from 'node:vm';
import { validPassword, bootstrapPassword } from '../../supabase/functions/_shared/passwordPolicy.ts';
import { withCors } from '../../supabase/functions/_shared/cors.ts';
import { smsFetch } from '../../supabase/functions/_shared/smsTransport.ts';

test('6.2.1 / 6.2.5 count code points, preserve passphrases and allow single categories', () => {
  for (const value of ['91827364509182', '  سلام  ', 'gqzprvwx', '🍀'.repeat(8), '!'.repeat(8)]) {
    assert.equal(validPassword(value), true);
  }
  for (const value of ['1234567', '12345678', 'password', '🍀'.repeat(7), '🍀'.repeat(19), null, 12345678, {}, undefined]) {
    assert.equal(validPassword(value), false);
  }
});
test('6.4.1 independent random bootstrap credentials', () => {
  assert.equal(new Set(Array.from({length: 100}, bootstrapPassword)).size, 100);
});
test('6.2.3 forward exact credentials, propagate mismatch and fail closed before rollout', async () => {
  const src = readFileSync('src/features/auth/services/authOperations.ts','utf8').replace(/^import .*$/gm,'');
  const {code} = await transform(src, {loader:'ts',format:'cjs',define:{'import.meta.env':'settings'}});
  const settings = {};
  const module = {exports:{}};
  const calls = [];
  const supabase = {auth:{async updateUser(input){
    calls.push(input);
    return {error: input.current_password === ' correct ' ? null : Error('mismatch')};
  }}};
  vm.runInNewContext(code,{module,settings,supabase,validPassword});
  const change = module.exports.updateCurrentUserPassword;
  await assert.rejects(change(' new pass ', ' correct '));
  settings.VITE_AUTH_CURRENT_PASSWORD_ENFORCED = 'true';
  await assert.rejects(change(' new pass ', ''));
  await assert.rejects(change('short', ' correct '));
  assert.equal(calls.length, 0);
  await assert.rejects(change(' new pass ', 'wrong'), /mismatch/);
  await change(' new pass ', ' correct ');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].password,' new pass ');
});
test('12.2.1 reject insecure destinations before network and disallow redirects', async t => {
  const send = t.mock.method(globalThis,'fetch',async () => new Response('ok'));
  for (const url of ['http://example.invalid','https://user:pass@example.invalid','bad']) {
    await assert.rejects(smsFetch(url,{}),/SMS_HTTPS_REQUIRED/);
  }
  assert.equal(send.mock.calls.length,0);
  await smsFetch('https://example.invalid',{redirect:'follow'});
  assert.equal(send.mock.calls[0].arguments[1].redirect,'error');
});
test('3.4.2 all Edge sources exclude wildcard origins',()=>{
  for (const file of globSync('supabase/functions/**/*.ts')) {
    assert.doesNotMatch(readFileSync(file,'utf8'), /access-control-allow-origin["']?\s*:\s*["']\*/i,file);
  }
});
test('3.4.2 allow exact and same origin, keep internal 401, deny suffix and opaque before handler',async()=>{
  let calls = 0;
  const wrapped = withCors(req => {
    calls++;
    return new Response(null,{status:req.method === 'OPTIONS' ? 204 : 401});
  }, key => key === 'SPARK_ALLOWED_ORIGINS' ? 'https://ui.invalid:8443,https://api.invalid' : undefined);
  const call = (origin,method='POST') => wrapped(new Request('https://api.invalid/x',{
    method,headers:origin ? {origin,'x-forwarded-host':'evil.invalid'} : {}
  }));
  for (const origin of ['null','https://evil.invalid','https://ui.invalid','https://ui.invalid.evil.invalid:8443']) {
    assert.equal((await call(origin)).status,403);
    assert.equal((await call(origin,'OPTIONS')).status,403);
  }
  assert.equal(calls,0);
  for (const origin of ['https://ui.invalid:8443','https://api.invalid',null]) {
    const response = await call(origin);
    assert.equal(response.status,401);
    assert.equal(response.headers.get('access-control-allow-origin'),origin);
    assert.match(response.headers.get('vary'),/Origin/);
    const preflight = await call(origin,'OPTIONS');
    assert.equal(preflight.status,204);
    assert.equal(preflight.headers.get('access-control-allow-origin'),origin);
  }
});
test('14.2.1 register only a clean Bale callback behind a verified gateway', async()=>{
  const src = readFileSync('supabase/functions/messenger-proxy/index.ts','utf8').replace(/^import .*$/gm,'');
  const {code} = await transform(src, {loader:'ts'});
  let handler;
  const calls = [];
  const env = {SUPABASE_URL:'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY:'fixture',
    PUBLIC_API_BASE_URL:'https://app.invalid'};
  const query = {select(){return this},eq(){return this}, async maybeSingle(){
    return {data:{is_admin:true,bot_token:'fixture',webhook_secret:'test-only'}};
  }};
  vm.runInNewContext(code,{URL,Response,withCors,console,
    Deno:{serve:fn=>handler=fn,env:{get:k=>env[k]}},
    createClient:()=>({from:()=>query}),requireFullAuthAccess:async()=>({ok:true,userId:'test'}),
    fetch:async(_,init)=>{calls.push(JSON.parse(init.body));return Response.json({ok:true,result:true})}
  });
  const clean='https://app.invalid/functions/v1/bale-webhook';
  const register=url=>handler(new Request('https://app.invalid/messenger-proxy',{
    method:'POST',body:JSON.stringify({channel:'bale',method:'setWebhook',params:{url,extra:'ignored'}})
  }));
  assert.equal((await register(clean)).status,503);
  env.BALE_VERIFIED_GATEWAY='true';
  for(const url of [clean+'?proof=fake',clean+'/extra',clean.replace('https:', 'http:')]){
    assert.equal((await register(url)).status,400);
  }
  assert.equal(calls.length,0);
  assert.equal((await register(clean)).status,200);
  assert.equal((await register(clean+"/")).status,200);
  assert.deepEqual(calls,[{url:clean},{url:clean}]);
});
