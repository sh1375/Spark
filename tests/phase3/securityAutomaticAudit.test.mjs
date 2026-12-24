import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transform } from 'esbuild';
import vm from 'node:vm';

test('security settings retain version and patch without a manual reason', async () => {
  const root = 'src/features/security-settings/';
  const source = readFileSync(root + 'services/securitySettingsService.ts', 'utf8');
  const {code} = await transform(source, {loader:'ts', format:'cjs'});
  const module = {exports:{}};
  let saved;
  const supabase = {rpc: async (name, args) => {
    assert.equal(name,'set_auth_security_settings_patch');
    saved = args;
    return {data:{ok:true,new_version:3}};
  }};
  vm.runInNewContext(code, {module, require: () => ({supabase})});
  const patch = {max_active_sessions: 3};
  const result = await module.exports.saveSecuritySettingsPatch({expectedVersion:2,patch});
  assert.equal(result.ok,true);
  assert.equal(saved.p_expected_version,2);
  assert.equal(saved.p_patch,patch);
  assert.match(saved.p_change_reason,/^ثبت خودکار/);
  assert.ok(saved.p_change_reason.length >= 10 && saved.p_change_reason.length <= 500);
  const form = readFileSync(root + 'components/SecuritySettingsConsole.tsx','utf8');
  assert.doesNotMatch(form,/validateChangeReason|changeReason|دلیل تغییر/);
  assert.match(form,/setStepUpOpen\(true\)/);
  assert.doesNotMatch(readFileSync('src/components/PortalConfig/AttachmentSecurity.tsx','utf8'), /attachmentReason|دلیل تغییر/);
});
