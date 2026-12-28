import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=(path)=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');

test('privileged phone changes require the dedicated caller-bound proof before any privileged reads or writes',()=>{
 const edge=read('supabase/functions/change-user-phone/index.ts');
 assert.match(edge,/userClient\.rpc\("spark_begin_admin_phone_change_v1"/);
 assert.match(edge,/userClient\.rpc\("spark_consume_admin_phone_change_v1"/);
 assert.ok(edge.indexOf('if (approval?.ok !== true)')<edge.indexOf('.auth.admin.listUsers()'));
 assert.ok(edge.indexOf('targetProfile?.is_admin !== false')<edge.indexOf('method: "PUT"'));
 assert.match(edge,/targetProfile\.is_security_admin !== false/);
 assert.match(edge,/callerProfile\?\.is_security_admin !== true/);
 assert.match(edge,/body\.mode !== "complete"/);
});
test('existing user editor obtains the exact challenge before new native TOTP and submits it once',()=>{
 const ui=read('src/components/UserManagementPanel.tsx');
 const dialog=read('src/features/security-settings/components/SecurityStepUpDialog.tsx');
 assert.match(ui,/mode: phoneProof \? 'complete' : 'begin'/);
 assert.match(ui,/setPhoneChange\(\{ updated: \{ \.\.\.updated \}, proofId: phoneResult\.proof_id \}\)/);
 assert.match(ui,/nativeProofOnly/);
 assert.match(ui,/handleSaveUser\(pending\.updated, undefined, pending\.proofId\)/);
 assert.match(dialog,/if \(nativeProofOnly\) \{\s*await verifyTotpFactor/);
});
