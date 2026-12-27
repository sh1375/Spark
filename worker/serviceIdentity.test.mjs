import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exactHttpsOrigin, readScopedToken, scopedClientOptions } from './serviceIdentity.js';

const segment = o => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = Math.floor(Date.now()/1000);
const token = (role, exp=now+120, iat=now) => [segment({alg:'HS256'}), segment({role,exp,iat,iss:'supabase',aud:'authenticated',sub:'11111111-1111-1111-1111-111111111111',jti:'0123456789abcdef0123456789abcdef'}), 'testsignature'].join('.');

test('strict HTTPS origin, no credentials or arbitrary URL components', () => {
  assert.equal(exactHttpsOrigin('https://api.example.invalid:8443'),'https://api.example.invalid:8443');
  for(const value of ['http://api.example.invalid','https://a:b@example.invalid','https://example.invalid/x','https://example.invalid/?x=1','https://example.invalid/#x']) assert.throws(()=>exactHttpsOrigin(value));
  assert.throws(() => scopedClientOptions({SPARK_AVATAR_SCOPED_TOKEN_FILE:'/not-used',SUPABASE_SERVICE_ROLE_KEY:'never'}),/forbidden/);
});

test('scoped credential rotation and expiry fail closed', {skip: process.getuid?.()!==0}, async () => {
  const d=fs.mkdtempSync(path.join(os.tmpdir(),'avatar-scoped-'));
  const f=path.join(d,'token.jwt'), env={SPARK_AVATAR_SCOPED_TOKEN_FILE:f,SUPABASE_URL:'https://example.invalid',SUPABASE_ANON_KEY:token('anon')};
  try{
    fs.writeFileSync(f, token('spark_avatar_worker'), {mode:0o640});
    const config=scopedClientOptions(env);
    assert.equal(await config.options.accessToken(),readScopedToken(f,now));
    fs.writeFileSync(f,token('service_role'));
    await assert.rejects(config.options.accessToken(),/scope/);
    fs.writeFileSync(f,token('spark_avatar_worker',now-1));
    await assert.rejects(config.options.accessToken(),/expired/);
    fs.writeFileSync(f,token('spark_avatar_worker',now+301));
    await assert.rejects(config.options.accessToken(),/scope/);
    fs.chmodSync(f,0o644);
    assert.throws(()=>readScopedToken(f),/Unsafe/);
    const link=path.join(d,'link');
    fs.symlinkSync(f,link);
    assert.throws(()=>readScopedToken(link));
    await assert.rejects(config.options.global.fetch('https://wrong.invalid/rest/v1/rpc/test'),/origin mismatch/);
  }finally{fs.rmSync(d,{recursive:true,force:true})}
});
