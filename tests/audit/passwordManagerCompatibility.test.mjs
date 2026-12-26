import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = p => readFileSync(new URL('../../'+p, import.meta.url), 'utf8');
const fields = (source, expression) => {
  const match=[...source.matchAll(/<input\b[\s\S]*?\/>/g)]
    .map(x=>x[0]).find(field=>new RegExp('value=\\{'+expression+'\\}').test(field));
  assert.ok(match, 'missing password field '+expression);
  return match;
};

test('login, recovery, registration and change fields expose password-manager hints', () => {
  const auth=read('src/components/AuthPage.tsx');
  const modal=read('src/app/layout/components/PasswordModal.tsx');
  for(const [source,expression,hint] of [
    [auth,'identifier','username'], [auth,'password','current-password'],
    [auth,'recoveryPassword','new-password'], [auth,'recoveryConfirmPassword','new-password'],
    [auth,'registrationForm\\.username','username'], [auth,'registrationForm\\.password','new-password'],
    [auth,'registrationForm\\.confirmPassword','new-password'],
    [modal,'pwForm\\.current','current-password'], [modal,'pwForm\\.next','new-password'],
    [modal,'pwForm\\.confirm','new-password']
  ]) {
    const field=fields(source,expression);
    assert.ok(field.includes('autoComplete="'+hint+'"'),expression);
    assert.match(field,/name="[^"]+"/);
    assert.doesNotMatch(field,/onPaste|onCopy|onCut|autoComplete="off"/i);
  }
  for(const source of [auth,modal]) assert.doesNotMatch(source,/onPaste\s*=|addEventListener\s*\(\s*['"]paste['"]/i);
});
