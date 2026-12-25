import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { safeMessagePreview, CONFIDENTIAL_MESSAGE_PREVIEW } from '../../src/features/messaging/confidentialPreview.ts';
test('confidential preview omits text, voice label and filename', ()=>{
 for(const value of ['sensitive text','filename.pdf','voice']) {
  assert.equal(safeMessagePreview('confidential',value),CONFIDENTIAL_MESSAGE_PREVIEW);
  assert.equal(safeMessagePreview('normal',value),value);
 }
});
test('chat notification payloads avoid unmasked body and attachment names',()=>{
 for(const path of ['src/components/Chat/ChatInputBar.tsx','src/components/Channels/ChannelInputBar.tsx']){
  const s=readFileSync(new URL('../../'+path,import.meta.url),'utf8');
  assert.match(s,/safeMessagePreview\(messageType,/);
  assert.doesNotMatch(s,/(?:fallbackMessage|message_preview): body\.trim\(/);
  assert.doesNotMatch(s,/notifyMembers\(preview\)/);
 }
});
