import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { writeOnlyCredentialPatch, SMS_CREDENTIAL_FIELDS, SOCIAL_CREDENTIAL_FIELDS } from '../../src/lib/writeOnlyCredentials.ts';
const read = p => readFileSync(new URL('../../'+p, import.meta.url), 'utf8');
test('15.3.1 both provider form payloads preserve blank credentials; explicit clear/replacement only', () => {
  for (const fields of [SMS_CREDENTIAL_FIELDS,SOCIAL_CREDENTIAL_FIELDS]) {
    const field=fields[0];
    assert.deepEqual(writeOnlyCredentialPatch(fields,{[field]:''},new Set(),true),{});
    assert.deepEqual(writeOnlyCredentialPatch(fields,{[field]:'synthetic replacement'},new Set(),true),{[field]:'synthetic replacement'});
    assert.deepEqual(writeOnlyCredentialPatch(fields,{},new Set([field]),true),{[field]:''});
    assert.throws(()=>writeOnlyCredentialPatch(fields,{[field]:'conflict'},new Set([field]),true));
    assert.deepEqual(writeOnlyCredentialPatch(fields,{[field]:'new'},new Set(),false),Object.fromEntries(fields.map(k=>[k,k===field?'new':''])));
  }
});
test('15.3.1 settings screens project metadata rather than actual secret columns', () => {
  for(const [path,table,forbidden] of [
    ['src/components/SmsConfig/ProvidersTab.tsx','sms_providers',SMS_CREDENTIAL_FIELDS],
    ['src/components/SocialNotifications/ChannelCard.tsx','social_channel_configs',SOCIAL_CREDENTIAL_FIELDS],
  ]) {
    const source=read(path);
    const re=new RegExp("from\\('"+table+"'\\)\\s*\\.select\\('([^']+)'\\)");
    const columns=source.match(re)?.[1]?.split(',');
    assert.ok(columns);
    for(const key of forbidden) {assert.ok(!columns.includes(key));assert.ok(columns.includes(key+'_configured'))}
    assert.ok(!columns.includes('*'));
  }
  assert.match(read('src/components/SmsConfig/ProviderForm.tsx'),/writeOnlyCredentialPatch\(SMS_CREDENTIAL_FIELDS/);
  assert.match(read('src/components/SocialNotifications/ChannelCard.tsx'),/writeOnlyCredentialPatch\(SOCIAL_CREDENTIAL_FIELDS/);
});
test('15.3.1 generated flags excluded from backup and defensive restore', () => {
  for(const p of ['supabase/functions/backup-data/index.ts','supabase/functions/restore-backup/index.ts'])
    for(const key of [...SMS_CREDENTIAL_FIELDS,...SOCIAL_CREDENTIAL_FIELDS]) assert.ok(read(p).includes(key+'_configured'));
});
