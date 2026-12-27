import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=(path:string)=>readFileSync(path,'utf8');
test('Bale bot, Safir and miniapp have independent panes with existing portal authorization',()=>{
 const ui=read('src/components/SocialNotificationsPanel.tsx');
 for (const key of ['bale','safir','miniapp','telegram']) assert.ok(ui.includes("key: '"+key+"'"));
 assert.ok(ui.includes("active === 'safir' && isSecurityAdmin && <BaleSafirPanel"));
 assert.ok(ui.includes("active === 'miniapp' && isAdmin && <BaleMiniAppPanel"));
 assert.ok(ui.includes('configTheme'));
 const portal=read('src/components/PortalConfigPage.tsx');
 assert.ok(portal.includes("case 'social_notifications':"));
});
test('Safir gets only a dedicated bounded ingress and reviewed Edge environment',()=>{
 const router=read('deploy/spark-cli/edge-main/index.ts');
 assert.match(router,/"bale-safir-admin":\["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_SCANNER_CA_B64","SPARK_SCANNER_HOST","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"\]/);
 assert.match(router,/\["chat-attachment-upload", "task-attachment-upload", "minutes-attachment-upload", "bale-safir-admin"\]/);
 for(const p of ['installation-universal-base.sh','install-platform-b.sh','airgap-waf.sh']){
  const text=read('deploy/spark-cli/lib/'+p);
  const blocks=[...text.matchAll(/location = \/functions\/v1\/bale-safir-admin \{([^}]+)\}/g)];
  assert.equal(blocks.length,p==='airgap-waf.sh'?2:1);
  for(const b of blocks){assert.match(b[1],/client_max_body_size 5m;/);assert.match(b[1],/proxy_read_timeout 130s;/)}
 }
});
