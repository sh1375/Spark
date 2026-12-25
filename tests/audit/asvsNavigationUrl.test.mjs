import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { safeChatLink,safeDailyJoinUrl,safeMessengerConnectUrl } from '../../src/lib/safeNavigationUrl.ts';
import { portalAssetUrl } from '../../src/lib/portalAssetUrl.ts';

test('untrusted external links reject non-web schemes, credentials and parser ambiguities',()=>{
 for(const value of ['javascript:alert(1)','JaVaScRiPt:alert(1)','data:text/html,x','blob:https://spark.invalid/id','file:///etc/passwd','//external.test/x','https://user:pass@example.com/','https://user@example.com/','https:///example.com','https://example.com/\\evil','https://example.com/\nfoo',' https://example.com/']) {
  assert.equal(safeChatLink(value),null,value);
 }
 assert.equal(safeChatLink('https://example.com/a?x=1'),'https://example.com/a?x=1');
 assert.equal(safeChatLink('http://intranet.example/a'),'http://intranet.example/a');
});
test('portal assets preserve portable local/Supabase/HTTPS assets but reject schemes, remote HTTP and protocol relative values',()=>{
 const base='http://spark.internal';
 assert.equal(portalAssetUrl('/logo-ui.webp',base),'/logo-ui.webp');
 assert.equal(portalAssetUrl('logo-ui.webp',base),'/logo-ui.webp');
 assert.equal(portalAssetUrl('https://project.supabase.co/storage/v1/object/public/portal-assets/logo.webp',base),'/storage/v1/object/public/portal-assets/logo.webp');
 assert.equal(portalAssetUrl('http://spark.internal/storage/v1/object/public/portal-assets/logo.webp',base),'/storage/v1/object/public/portal-assets/logo.webp');
 assert.equal(portalAssetUrl('https://assets.example/logo.png',base),'https://assets.example/logo.png');
 for(const value of ['javascript:alert(1)','data:image/svg+xml,x','blob:http://spark.internal/x','//evil.test/x','\\\\evil.test/x','http://external.test/logo.png','https://u@assets.example/logo.png'])assert.equal(portalAssetUrl(value,base),null,value);
});
test('Daily token navigation requires the exact provider room shape and no foreign origin',()=>{
 const path='/spark-'+'a'.repeat(32);
 const ok='https://tenant.daily.co'+path+'?t=abc.def';
 assert.equal(safeDailyJoinUrl(ok),ok);
 for(const value of ['http://tenant.daily.co'+path+'?t=abc','https://tenant.daily.co.evil.example'+path+'?t=abc','https://evil.example'+path+'?t=abc','https://u@tenant.daily.co'+path+'?t=abc','https://tenant.daily.co:444'+path+'?t=abc','https://tenant.daily.co/not-room?t=abc','https://tenant.daily.co'+path+'?t=abc&t=duplicate',ok+'&redirect=https://evil.example',ok+'#fragment','javascript:alert(1)'])assert.equal(safeDailyJoinUrl(value),null,value);
});
test('messenger tokens only navigate to expected bot deep-link origins',()=>{
 assert.equal(safeMessengerConnectUrl('https://t.me/spark_bot?start=abc123','telegram'),'https://t.me/spark_bot?start=abc123');
 assert.equal(safeMessengerConnectUrl('https://ble.ir/spark_bot?start=one-time','bale'),'https://ble.ir/spark_bot?start=one-time');
 for(const url of ['https://t.me.evil.test/spark_bot?start=abc','https://u@t.me/spark_bot?start=abc','https://ble.ir/spark_bot?start=abc','https://t.me/other/path?start=abc','https://t.me/spark_bot?start=abc&redirect=other','https://t.me/spark_bot?start=abc#x'])assert.equal(safeMessengerConnectUrl(url,'telegram'),null,url);
});
test('actual navigation sinks use context-specific validators',()=>{
 for(const path of ['src/components/Calendar/MeetingDetailModal.tsx','src/components/Chat/ChatPage.tsx','src/features/notifications/components/IncomingCallPrompt.tsx']){
  const s=readFileSync(new URL('../../'+path,import.meta.url),'utf8');
  assert.match(s,/const joinUrl = safeDailyJoinUrl\(/);
  assert.match(s,/window\.location\.assign\(joinUrl\)/);
  assert.doesNotMatch(s,/window\.location\.assign\(data\.joinUrl\)/);
 }
 const t=readFileSync(new URL('../../src/components/Profile/TelegramConnectSection.tsx',import.meta.url),'utf8');
 assert.match(t,/safeMessengerConnectUrl\(data.url, 'telegram'\)/);
 assert.doesNotMatch(t,/window\.open\(data.url/);
});
