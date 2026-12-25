import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');

test('five final ordinary wildcard readers are now explicit',()=>{
 for (const path of ["src/components/Calendar/useCalendarDataActions.ts","src/components/Chat/ChatConversationView.tsx","src/components/Channels/ChannelConversationView.tsx","src/components/OrgStructurePage.tsx","src/components/SystemMonitoring/TasksMonitor.tsx"]) {
  assert.doesNotMatch(read(path),/\.select\(\s*['"]\*/);
 }
});
test('chat rendering omits internal client identifier, and targeted loading stays in conversation',()=>{
 const s=read('src/components/Chat/ChatConversationView.tsx');
 const columns=[...s.matchAll(/\.from\('chat_messages'\)\s*\.select\('([^']+)'\)/g)].map(m=>m[1].split(','));
 assert.ok(columns.some(c=>c.includes('file_url')&&c.includes('deleted_for_receiver')));
 assert.equal(columns.some(c=>c.includes('client_id')),false);
 assert.match(s,/\.eq\('id', messageId\)\s*\.eq\('conversation_id', conversation.id\)\s*\.eq\('deleted_for_all', false\)/);
});
test('channel pinned preview uses only its display fields and hides confidential body',()=>{
 const s=read('src/components/Channels/ChannelConversationView.tsx');
 assert.equal((s.match(/select\('id,body,pinned_by,message_type'\)/g)||[]).length,2);
 assert.match(s,/\.eq\('channel_id', channel.id\)\.in\('id', ids\)/);
 assert.match(read('src/components/Channels/Conversation/Panels.tsx'),/safeMessagePreview\(m.message_type,/);
});
test('workflow reads the existing canonical workflow relation',()=>{
 const s=read('src/components/SystemMonitoring/TasksMonitor.tsx');
 assert.match(s,/\.from\('task_workflow_steps'\)\.select\('id,task_id,actor_id,action,from_user_id,to_user_id,note,created_at'\)/);
 assert.doesNotMatch(s,/\.from\('task_workflow'\)/);
});
