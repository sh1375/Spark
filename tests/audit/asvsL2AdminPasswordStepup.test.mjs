import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=(path)=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');

test('privileged password reset is a separate proof-bound security-admin action',()=>{
 const edge=read('supabase/functions/admin-users/index.ts');
 assert.match(edge,/passwordAction \? callerProfile\.is_security_admin !== true/);
 assert.match(edge,/userClient\.rpc\("spark_begin_admin_password_reset_v1"/);
 assert.match(edge,/if\("password" in body\)/);
 assert.match(edge,/body\.mode!=="complete"/);
 assert.match(edge,/userClient\.rpc\("spark_consume_admin_password_reset_v1"/);
 assert.ok(edge.indexOf('if(approval?.ok!==true)')<edge.indexOf('.auth.admin.updateUserById(user_id, { password })'));
 assert.match(edge,/targetProfile\?\.is_admin!==false\|\|targetProfile\.is_security_admin!==false/);
 assert.match(edge,/callerUserId===user_id/);
 assert.match(edge,/if \(req\.method === "POST" && action === "create"\)/);
 const begin=edge.slice(edge.indexOf('if(body.mode==="begin")'),edge.indexOf('if(body.mode!=="complete"'));
 assert.doesNotMatch(begin,/p_password:/);
 assert.doesNotMatch(begin,/password:\s*body\.password/);
});
test('existing PasswordPanel starts proof without transmitting password and uses fresh native TOTP',()=>{
 const panel=read('src/components/UserManagement/PasswordPanel.tsx');
 assert.match(panel,/mode:'begin',user_id:user\.user_id\}/);
 assert.match(panel,/mode:'complete',user_id:user\.user_id,password:pass,proof_id:proof/);
 assert.match(panel,/nativeProofOnly/);
 assert.match(panel,/await handleSave\(proof\)/);
});
