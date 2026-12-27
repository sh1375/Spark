import test from 'node:test';
import assert from 'node:assert/strict';
import { inferNativeLoginIdentifier } from '../../src/features/auth/services/nativeLoginIdentifier';

test('unified native login infers one method without changing username or email', () => {
  for (const [input,method,identifier] of [
    [' test.user ', 'username', 'test.user'],
    ['123456', 'username', '123456'],
    ['User@Example.com', 'email', 'User@Example.com'],
    ['09121234567', 'phone', '989121234567'],
    ['+98 (912) 123-4567', 'phone', '989121234567'],
    ['00989121234567', 'phone', '989121234567'],
    ['9121234567', 'phone', '989121234567'],
    ['۰۹۱۲۱۲۳۴۵۶۷', 'phone', '989121234567'],
    ['٠٩١٢١٢٣٤٥٦٧', 'phone', '989121234567'],
    ['a09121234567', 'username', 'a09121234567'],
  ]) assert.deepEqual(inferNativeLoginIdentifier(input), { method, identifier });
});

test('native credential surface and registration are not mutated by legacy login shim', async () => {
  const { readFileSync }=await import('node:fs');
  const read=(p:string)=>readFileSync(new URL('../../'+p, import.meta.url),'utf8');
  const ui=read('src/features/auth/components/NativePasswordCodePages.tsx');
  const app=read('src/components/AuthPage.tsx');
  const shim=read('src/auth-login-unified-tabs.ts');
  assert.match(ui,/spark-native-password-page/);
  assert.match(ui,/inferNativeLoginIdentifier\(identifier\)/);
  assert.match(ui,/ورود با شناسه/);
  assert.match(ui,/nativeSmsVerify\(request/);
  assert.doesNotMatch(ui,/\?login=sms/);
  assert.match(app,/data-auth-mode=\{mode\}/);
  assert.doesNotMatch(app,/nativeOtpView|\?login=sms/);
  assert.match(shim,/\[data-auth-mode="register"\]/);
  assert.match(shim,/\[data-native-auth="true"\]/);
});

test('all credential pages stay on Auth and SMS returns a bounded PKCE code', async()=>{
  const {readFileSync}=await import('node:fs');
  const read=(p:string)=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
  const ui=read('src/features/auth/components/NativePasswordCodePages.tsx');
  const main=read('src/components/AuthPage.tsx');
  const flow=read('src/features/auth/services/nativePasswordCode.ts');
  const verify=read('supabase/functions/verify-phone-login-otp-v2/index.ts');
  const codes=read('supabase/functions/verify-phone-login-otp-v2/nativeSmsCodes.ts');
  const nginx=read('deploy/auth-policy/native-code-candidate/auth-origin.nginx.example.conf');
  assert.match(ui,/setMode\('sms'\)/);
  assert.match(main,/native.authOrigin\+'\/register'/);
  assert.match(main,/native.authOrigin\+'\/forgot-password'/);
  assert.match(flow,/flow:'sms'/);
  assert.match(verify,/allowedOrigin!==native.authOrigin/);
  assert.match(verify,/allowedOrigin!==native.appOrigin/);
  assert.match(codes,/delete from private.spark_native_sms_codes where code_hash=/);
  assert.match(codes,/code_challenge=\$\{challenge\} and expires_at>clock_timestamp\(\)/);
  assert.match(codes,/AES-GCM/);
  assert.match(nginx,/location = \/register/);
  assert.match(nginx,/location = \/forgot-password/);
});
