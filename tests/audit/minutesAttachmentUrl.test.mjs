import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = p => readFileSync(new URL('../../'+p, import.meta.url), 'utf8');
test('minutes upload sends file body and auth headers, not URL capability', () => {
  const ui=read('src/lib/minutesAttachments.ts');
  const edge=read('supabase/functions/minutes-attachment-upload/index.ts');
  assert.doesNotMatch(ui, /uploadToSignedUrl|createSignedUrl|upload_token/);
  assert.doesNotMatch(edge, /createSignedUploadUrl|signed_url|upload_token/);
  assert.match(ui, /body: form/);
  assert.match(ui, /Authorization.*Bearer/);
  assert.match(edge, /requireFullAuthAccess\(req\)/);
  assert.match(edge, /userClient!\.rpc\(\s*"begin_minutes_attachment_upload"/);
  assert.match(edge, /\.upload\(storage_path, file/);
  assert.match(edge, /upsert: false/);
  assert.match(edge, /total > MAX_BODY/);
  assert.match(edge, /body.size_bytes !== file.size/);
  assert.match(ui, /finalize_minutes_attachment/);
});
test('minutes download preserves authorized RPC and Storage SELECT, emits only a local blob URL', () => {
  const ui=read('src/lib/minutesAttachments.ts');
  assert.match(ui, /get_minutes_attachment_signed_url[\s\S]*?\.download\(path\)/);
  assert.match(ui, /URL.createObjectURL\(file\)/);
  for(const p of ['Detail/TabFinalVersion.tsx','Shared/AttachmentManager.tsx']) {
    assert.match(read('src/components/Minutes/'+p), /URL.revokeObjectURL\(url\)/);
  }
});
