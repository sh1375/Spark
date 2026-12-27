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
  assert.match(ui,/\?login=sms/);
  assert.match(app,/data-auth-mode=\{mode\}/);
  assert.match(app,/nativeOtpView/);
  assert.match(shim,/\[data-auth-mode="register"\]/);
  assert.match(shim,/\[data-native-auth="true"\]/);
});
