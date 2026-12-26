import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');

test('client stores PKCE verifier only at application origin and strips callback before token handling',()=>{
  const flow=read('src/features/auth/services/nativePasswordCode.ts');
  assert.match(flow,/location.origin!==c.appOrigin/);
  assert.match(flow,/crypto\.subtle\.digest\('SHA-256'/);
  assert.match(flow,/sessionStorage\.setItem\(pendingKey/);
  const challenge=flow.slice(flow.indexOf('destination.hash='),flow.indexOf('location.assign('));
  assert.doesNotMatch(challenge,/verifier/);
  assert.match(flow,/location.origin!==c.authOrigin/);
  assert.match(flow,/callback.hash=new URLSearchParams\(\{code,state:/);
  assert.match(flow,/if\(callbackPromise\)return callbackPromise/);
  assert.match(flow,/sessionStorage\.removeItem\(pendingKey\)/);
  assert.ok(flow.indexOf("history.replaceState(null,'',location.pathname)",flow.indexOf('completeNativeCallback'))<flow.indexOf("operation:'exchange'"));
  assert.match(flow,/p.state!==pending.state/);
  assert.doesNotMatch(flow,/SPARK_NATIVE_PASSWORD_CODE_KEY|X-Spark-Native-Code-Key/);
});
test('native-enabled app has no credential form; dedicated origin cannot mount app UI',()=>{
  const page=read('src/components/AuthPage.tsx');
  assert.match(page,/nativePasswordCodeEnabled \? \(/);
  assert.match(page,/beginNativePasswordLogin\(credentialMethod\)/);
  assert.match(page,/if \(nativePasswordCodeEnabled\).*return;/);
  const app=read('src/App.tsx');
  assert.match(app,/window.location.origin===native.authOrigin\)return/);
  assert.ok(app.indexOf("window.location.origin===native.authOrigin")<app.indexOf("return <StandardApplication"));
  const origin=read('src/features/auth/components/NativePasswordCodePages.tsx');
  assert.match(origin,/autoComplete="current-password"/);
  assert.doesNotMatch(origin,/lib\/supabase|signInWithPassword/);
});
test('gateway feature flag rejects legacy and validates canonical session before release',()=>{
  const edge=read('supabase/functions/password-login/index.ts');
  assert.match(edge,/operation!=="authorize"\|\|allowedOrigin!==codeConfig.authOrigin/);
  assert.match(edge,/origin!==config.appOrigin/);
  assert.match(edge,/http:\/\/auth:9999\/spark\/native-password\//);
  assert.match(edge,/redirect:"error"/);
  assert.match(edge,/private\.spark_password_code_gateway_context/);
  assert.match(edge,/nativeCodePost\(config,"exchange"/);
  const finalizer=edge.slice(edge.indexOf('async function completePasswordGatewaySession'),edge.indexOf('Deno.serve'));
  assert.ok(finalizer.indexOf('getUser(accessToken)')<finalizer.indexOf('authorize_password_gateway_session_v1'));
  assert.ok(finalizer.indexOf('authorize_password_gateway_session_v1')<finalizer.indexOf('refresh_token: refreshToken'));
  assert.match(finalizer,/register_session_security_state_v2/);
  assert.match(finalizer,/localLogout\(accessToken\)/);
  const migration=read('supabase/migrations/20261226190001_native_password_code_gateway.sql');
  assert.match(migration,/REVOKE ALL .* FROM PUBLIC,anon,authenticated,service_role/);
  assert.match(migration,/ENABLE ROW LEVEL SECURITY/);
});
