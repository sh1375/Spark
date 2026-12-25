import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { safeSameOriginNavigationUrl, safeMailtoHref, safeTelHref } from '../../src/lib/safeNavigationUrl.ts';

test('notification navigation requires the exact app web origin; Blob URLs are not app documents',()=>{
 const base='https://spark.test';
 const sw=readFileSync(new URL('../../public/pwa-notifications-sw.js',import.meta.url),'utf8');
 const helper=sw.slice(0,sw.indexOf('// Both Web Push'));
 const worker=vm.runInNewContext(helper+'\nsafeSparkActionUrl',{URL});
 const fixtures=[
  ['chat','https://spark.test/chat'],['/tasks?focus=1','https://spark.test/tasks?focus=1'],
  ['https://spark.test/notes','https://spark.test/notes'],['javascript:alert(1)',null],
  ['data:text/html,test',null],['blob:https://spark.test/synthetic',null],
  ['https://other.test/x',null],['//spark.test/x',null],['https://user@spark.test/x',null],
  ['https://spark.test/\\foo',null],['https://spark.test/\nfoo',null],['http://spark.test/x',null],
 ];
 for(const [input,expected] of fixtures){
  assert.equal(safeSameOriginNavigationUrl(input,base),expected,input);
  assert.equal(worker(input,base),expected,input);
 }
 assert.equal(safeSameOriginNavigationUrl('/chat','http://spark.local'),'http://spark.local/chat');
 assert.equal(worker('/chat','http://spark.local'),'http://spark.local/chat');
 assert.match(sw,/safeSparkActionUrl\(payload.actionUrl/);
 assert.match(sw,/safeSparkActionUrl\(event.notification/);
 const desktop=readFileSync(new URL('../../src/lib/pwaNotificationBridge.ts',import.meta.url),'utf8');
 assert.match(desktop,/safeSameOriginNavigationUrl\(row.action_url/);
});
test('contact URLs allow normal recipient/dial strings but not mail headers or dial commands',()=>{
 assert.equal(safeMailtoHref('user+tag@example.com'),'mailto:user%2Btag@example.com');
 assert.equal(safeMailtoHref('user@example.test'),'mailto:user@example.test');
 for(const bad of ['victim@example.com?bcc=attacker@example.com','victim@example.com\r\nBcc:x','victim@example.com,other@example.com','victim%0a@example.com','javascript:alert(1)','x@y/foo'])assert.equal(safeMailtoHref(bad),null,bad);
 assert.equal(safeTelHref('+۹۸ (۹۱۲) ۳۴۵-۶۷۸۹'),'tel:+989123456789');
 assert.equal(safeTelHref('1234'),'tel:1234');
 for(const bad of ['123;ext=99','123?foo','*123#','123,456','123\n456','javascript:alert(1)'])assert.equal(safeTelHref(bad),null,bad);
});
