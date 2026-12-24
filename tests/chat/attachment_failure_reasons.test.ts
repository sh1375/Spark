import assert from 'node:assert/strict';
import test from 'node:test';
import { uploadFailure } from '../../src/lib/chatUpload';
import { messages } from '../../supabase/functions/_shared/chatPolicy';

test('attachment rejection reason survives structured HTTP response', async () => {
  for (const code of ['FORMAT','MALWARE','SCAN_LIMIT','ARCHIVE_CONTENT','ENCRYPTED_CONTENT','CONTENT','SCANNER','DATABASE','QUOTA'] as const) {
    const status = code === 'SCANNER' || code === 'DATABASE' ? 503 : code === 'QUOTA' ? 429 : 422;
    assert.equal(await uploadFailure({context: new Response(JSON.stringify({code}), {status})}), code);
    assert.ok(messages[code].length > 15);
  }
  assert.notEqual(messages.MALWARE, messages.FORMAT);
  assert.notEqual(messages.MALWARE, messages.CONTENT);
  assert.equal(await uploadFailure({context: new Response('', {status:503})}), 'UNAVAILABLE');
  assert.equal(await uploadFailure({context: new Response('', {status:422})}), 'CONTENT');
  assert.equal(await uploadFailure({context: new Response('', {status:429})}), 'BUSY');
});
