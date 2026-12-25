import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read=p=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');

test('identified database mutation responses use explicit return fields',()=>{
 for(const path of ["src/components/CalendarMeetingForm.tsx","src/components/Channels/Conversation/GroupTaskModal.tsx","src/components/Channels/WorkTopicsPanel.tsx","src/components/GroupsPage.tsx","src/components/Chat/ChatMessageOverlays.tsx","src/components/Chat/ChatInputBar.tsx","src/components/DailyReportConfigPanel.tsx","src/components/NotesPage.tsx","src/components/Spark/SparkAssistantCore.tsx","src/components/TasksPage.tsx","src/features/meetings/components/MeetingCard/PendingMeetingsModal.tsx","src/features/meetings/repositories/meetingPersistenceRepository.ts","src/features/meetings/repositories/meetingContactsRepository.ts","supabase/functions/rahyab-sms/handler.ts"]) {
  assert.doesNotMatch(read(path),/\.select\(\s*\)/,path);
 }
});
test('task list uses the complete consumed render/edit model but not raw source body',()=>{
 const s=read('src/components/TasksPage.tsx');
 const fields=s.match(/\.from\('tasks'\)\.select\('([^']+)', \{ count:/)?.[1]?.split(',');
 assert.ok(fields);
 assert.ok(fields.includes('current_assignee_id')&&fields.includes('source_message_id')&&fields.includes('reminder_at'));
 assert.ok(!fields.includes('source_message_body')&&!fields.includes('*'));
});
