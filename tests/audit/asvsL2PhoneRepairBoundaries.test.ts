import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { activePhoneSecurityAdmin,ordinaryActivePhoneTarget,canAdminMutatePhone } from '../../supabase/functions/_shared/adminPhonePolicy.ts';
const read=(path:string)=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');

test('only active security administrators can mutate only explicit ordinary active targets',()=>{
 const actor={is_security_admin:true,is_admin:true,is_active:true,account_status:'ACTIVE'};
 const ordinary={is_security_admin:false,is_admin:false,is_active:true,account_status:'ACTIVE'};
 assert.equal(activePhoneSecurityAdmin(actor),true);
 assert.equal(ordinaryActivePhoneTarget(ordinary),true);
 assert.equal(canAdminMutatePhone('actor','target',actor,ordinary),true);
 for(const invalid of [{...actor,is_security_admin:false},{...actor,is_active:false},{...actor,account_status:'SUSPENDED'},null]) {
  assert.equal(canAdminMutatePhone('actor','target',invalid,ordinary),false);
 }
 for(const invalid of [{...ordinary,is_admin:true},{...ordinary,is_security_admin:true},{...ordinary,is_security_admin:null},{...ordinary,is_active:false},null]) {
  assert.equal(canAdminMutatePhone('actor','target',actor,invalid),false);
 }
 assert.equal(canAdminMutatePhone('actor','actor',actor,ordinary),false);
});
test('single phone sync requires exact server proof only for mutation; existing status check remains',()=>{
 const source=read('supabase/functions/sync-profile-phone-to-auth/index.ts');
 assert.match(source,/action\s*!==\s*"check"\s*&&\s*!canAdminMutatePhone/);
 assert.match(source,/userClient\.rpc\("spark_begin_admin_phone_change_v1"/);
 assert.match(source,/userClient\.rpc\("spark_consume_admin_phone_change_v1"/);
 assert.ok(source.indexOf('if(data?.ok!==true)')<source.indexOf('method: "PUT"'));
 assert.ok(source.indexOf('normalizeIranPhone(latestTarget?.phone)!==normalizedPhone')<source.indexOf('method: "PUT"'));
 assert.match(source,/if\s*\(action\s*===\s*"check"\)/);
 const ui=read('src/components/UserManagement/PhoneSyncPanel.tsx');
 assert.match(ui,/action: proof \? 'sync' : 'begin_sync'/);
 assert.match(ui,/nativeProofOnly/);
});
test('bulk checks protected targets at runtime while preserving recent TOTP policy and ordinary repair',()=>{
 const source=read('supabase/functions/bulk-sync-profile-phones/index.ts');
 assert.match(source,/mode !== "dry_run"/);
 assert.match(source,/has_recent_totp_stepup_grant/);
 assert.match(source,/ordinaryActivePhoneTarget\(profile\)/);
 assert.match(source,/currentPhoneMutationAllowed\(supabase,callerUserId,row.user_id,normalized\)/);
 assert.match(source,/currentPhoneMutationAllowed\(supabase,callerUserId,r.user_id,normalized\)/);
 assert.match(source,/protected_skipped:protectedSkipped/);
 assert.match(source,/CANARY_FAILED/);
});
test('legacy orphan repair is a security-admin fresh-factor action with exact target and fail-closed dependencies',()=>{
 const source=read('supabase/functions/phone-orphan-repair/index.ts');
 assert.match(source,/if\s*\(action === "diagnose"\)/);
 assert.ok(source.indexOf('has_recent_totp_stepup_grant')<source.indexOf('.auth.admin.deleteUser('));
 assert.match(source,/orphanRow\?\.has_dependent_records !== false/);
 assert.match(source,/\.eq\("normalized_phone",normalizedOrphanPhone\)/);
 assert.doesNotMatch(source,/\.filter\("phone", "ilike"/);
 assert.match(source,/canAdminMutatePhone\(callerUserId,primaryProfile.user_id,latestCaller,latestTarget\)/);
 assert.match(source,/phone_synced:syncSuccess|phone_synced: syncSuccess/);
 assert.match(source,/ok: syncSuccess/);
});
