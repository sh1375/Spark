import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
test('monitor unlock is not client-side and preview never requests raw body',()=>{
 const s=read('src/components/SystemMonitoring/ChatMonitor.tsx');
 assert.doesNotMatch(s,/SUPERADMIN_CODE|superAdminVerified|\.select\('[^']*\bbody\b/);
 assert.match(s,/spark_monitor_chat_preview_v1/);assert.match(s,/spark_monitor_channel_preview_v1/);
 assert.doesNotMatch(read('src/components/SystemMonitoring/utils.ts'),/SUPERADMIN_CODE/);
});
test('monitor server projection uses existing RLS and suppresses confidential content',()=>{
 const s=read('supabase/migrations/20261225110000_mask_monitor_preview.sql');
 assert.equal((s.match(/security invoker/g)||[]).length,2);
 assert.equal((s.match(/when m.message_type::text='confidential' then null::text/g)||[]).length,2);
 assert.equal((s.match(/private\.is_current_session_fully_authorized\(\)/g)||[]).length,2);
});