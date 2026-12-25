import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
test('task download uses private storage authentication, local download and cleanup',()=>{
  const code=readFileSync(new URL('../../src/components/Tasks/ActionCapabilitiesPanel.tsx',import.meta.url),'utf8');
  assert.doesNotMatch(code,/createSignedUrl|uploadToSignedUrl|createSignedUploadUrl/);
  assert.match(code,/\.from\('task-attachments'\)\.download\(a\.file_path\)/);
  assert.match(code,/URL\.createObjectURL\(data\)/);
  assert.match(code,/URL\.revokeObjectURL\(url\)/);
});
