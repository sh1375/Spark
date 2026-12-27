import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../../src/components/PortalConfig/' + path, import.meta.url), 'utf8');
const source = read('AttachmentSecurity.tsx');
const theme = read('configTheme.ts');
const section = read('SectionCard.tsx');

test('attachment controls use the shared portal design system and responsive layout', () => {
  assert.match(source, /<SectionCard title="امنیت و مدیریت پیوست‌ها"/);
  assert.match(section, /className=\{configTheme\.card\}/);
  assert.match(source, /grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3/);
  assert.match(source, /grid-cols-1 gap-3 sm:grid-cols-2/);
  assert.match(source, /md:col-span-2/);
  for (const token of ['field','primary','secondary','danger','label','muted']) {
    assert.match(source, new RegExp('configTheme\\.' + token));
  }
  assert.match(theme, /dark:bg-slate-900/);
  assert.match(theme, /bg-violet-600/);
  assert.match(theme, /min-h-11 w-full min-w-0/);
  assert.match(theme, /sm:min-h-9 sm:w-auto/);
});
test('policy fields keep their input identity and accessible state', () => {
  assert.match(source, /type="checkbox"\s+name=\{'att-' \+ k\}/);
  assert.match(source, /checked=\{policy\[k\]\}/);
  assert.match(source, /name=\{'att-' \+ k\}[\s\S]+type="number"/);
  assert.match(source, /name="archiveUser"/);
  assert.match(source, /name="attachmentUserId"/);
  assert.match(source, /aria-busy=\{busy\}/);
  assert.match(source, /role="alert"/);
  assert.match(source, /role="status"/);
  assert.match(source, /peer-focus-visible:ring/);
});
test('presentation refactoring retains the exact policy mutation protocol', () => {
  assert.match(source, /chat-attachment-upload\?policy=1/);
  assert.match(source, /body: \{ changes \}/);
  assert.match(source, /apply\(\{ revision: policy.revision, stopped: !policy.stopped \}\)/);
  assert.match(source, /const \{ senders, \.\.\.changes \} = policy;\s+void apply\(changes\)/);
  assert.match(source, /apply\(\{ revision: policy.revision, target, allow: !policy.senders.includes\(target\) \}\)/);
  assert.match(source, /window.dispatchEvent\(new Event\('spark-attachment-policy'\)\)/);
});
