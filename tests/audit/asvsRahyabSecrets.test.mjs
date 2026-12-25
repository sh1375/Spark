import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { publicRahyabSettings, rahyabSecretsPatch, redactProviderText } from '../../supabase/functions/rahyab-sms/settingsPolicy.ts';
const current = {username:'vendor-user',password:'vendor&password',token:'vendor<token>',short_code:'123',soap_url:'https://example.test',is_active:true,extra:'private'};
test('15.3.1 provider response is an explicit safe subset', () => {
  const view = publicRahyabSettings(current);
  assert.deepEqual(view, {short_code:'123',soap_url:'https://example.test',is_active:true,username_configured:true,password_configured:true,token_configured:true});
});
test('15.3.1 blank fields preserve, clear explicit, invalid active config rejected', () => {
  assert.deepEqual(rahyabSecretsPatch({username:'',password:'',token:'',is_active:true},current),{});
  assert.deepEqual(rahyabSecretsPatch({password:'new-secret',clear_token:true,is_active:true},current),{password:'new-secret',token:''});
  assert.throws(() => rahyabSecretsPatch({clear_username:true,clear_token:true,is_active:true},current));
  assert.throws(() => rahyabSecretsPatch({password:'new',clear_password:true},current));
  assert.throws(() => rahyabSecretsPatch({password:123},current));
  assert.deepEqual(rahyabSecretsPatch({is_active:false},null),{username:'',password:'',token:''});
});
test('15.3.1 provider diagnostics eliminate both token and password', () => {
  const text = redactProviderText('vendor&lt;token&gt; vendor&amp;password vendor%3Ctoken%3E vendor-user', [current.token,current.password,current.username]);
  assert.equal(text,'[redacted] [redacted] [redacted] [redacted]');
  const handler = readFileSync(new URL('../../supabase/functions/rahyab-sms/handler.ts',import.meta.url),'utf8');
  assert.match(handler,/settings: publicRahyabSettings\(data\)/);
  assert.match(handler,/settings: publicRahyabSettings\(saved\.data\)/);
  assert.doesNotMatch(handler,/requestBody: soapBody|maskXml\(soapBody, \["uPassword"\]\)|responseBody: soap\.rawXml|responseHeaders: soap\.responseHeaders/);
});
