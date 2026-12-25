import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
test('restoring legacy backups cannot overwrite derived chat previews',()=>{
 const source=readFileSync(new URL('../../supabase/functions/restore-backup/index.ts',import.meta.url),'utf8');
 const start=source.indexOf('function sanitizeRows(');
 const end=source.indexOf('async function restoreTable(',start);
 assert.ok(start>=0&&end>start);
 const sanitizer=source.slice(start,end);
 assert.match(sanitizer,/if \(table === 'chat_conversations'\) delete row\.last_message_text;/);
 assert.match(sanitizer,/if \(table === 'channels'\) delete row\.last_message_preview;/);
 assert.doesNotMatch(sanitizer,/delete row\.body\b/);
 assert.match(source.slice(end),/const \{ clean, skipped \} = sanitizeRows\(table, rows, userIds\)/);
});
