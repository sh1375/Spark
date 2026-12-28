import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { commonPasswords } from '../../supabase/functions/_shared/commonPasswords.ts';
import { validPassword, bootstrapPassword } from '../../supabase/functions/_shared/passwordPolicy.ts';
import { safeAttachmentUrl } from '../../src/lib/safeAttachmentUrl.ts';

test('4000 eligible public common-password entries are denied offline', () => {
  assert.equal(new Set(commonPasswords).size,4000);
  assert.ok(commonPasswords.every(p => [...p].length>=8 && new TextEncoder().encode(p).length<=72));
  assert.ok(commonPasswords.every(p => !validPassword(p)));
  for (const value of ['91827364509182', '  سلام  ', '🍀'.repeat(18), 'not-common-passphrase-37']) assert.equal(validPassword(value),true);
  assert.equal(validPassword('🍀'.repeat(64)),true);
  assert.equal(validPassword('🍀'.repeat(256)),true);
  assert.equal(validPassword('🍀'.repeat(257)),false);
  assert.equal(validPassword(bootstrapPassword()),true);
});
test('contextual password bases are denied offline without altering actual credentials', () => {
  for (const value of ['ShahrMeetingAdmin2026!', 'بانك‌ شهر۱۴۰۵!', 'مدير امنيت۱۴۰۵!', 'SparkAdmin123', 'Bank-Shahr_Admin!۱۴۰۵']) assert.equal(validPassword(value),false);
  assert.equal(validPassword('A strong sentence about Spark and meetings'),true);
});
test('notes links reject unsafe schemes and credentials', () => {
  const base='https://app.invalid';
  for (const value of ['javascript:alert(1)','data:text/html,test','file:///tmp/test','blob:https://app.invalid/x','http://external.invalid/a','https://user:pass@app.invalid/a',' javaScript:alert(1)',null]) assert.equal(safeAttachmentUrl(value,base),null);
  assert.equal(safeAttachmentUrl('/storage/file%20name',base),'https://app.invalid/storage/file%20name');
  assert.equal(safeAttachmentUrl('https://storage.invalid/file',base),'https://storage.invalid/file');
  assert.equal(safeAttachmentUrl('/storage/file','http://airgap.invalid'),'http://airgap.invalid/storage/file');
});

test('Auth operations explain the current Unicode password policy rather than the old bcrypt byte limit', () => {
  const source = readFileSync(new URL('../../src/features/auth/services/authOperations.ts', import.meta.url), 'utf8');
  assert.equal((source.match(/۲۵۶ کاراکتر \(۱۰۲۴ بایت UTF-8\)/g) || []).length, 2);
  assert.doesNotMatch(source, /۷۲ بایت/);
  assert.equal(validPassword('آ'.repeat(64)), true);
  assert.equal(validPassword('🍀'.repeat(256)), true);
  assert.equal(validPassword('🍀'.repeat(257)), false);
});
