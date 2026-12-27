import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBaleMiniAppPreview, normalizeMiniAppConfig } from '../../src/lib/baleMiniApp.ts';
const config={bot_username:'@example_bot',target_url:'https://miniapp.example.org/',button_text:'ورود به سامانه',short_name:''};
test('Bale MiniApp private and group payloads are distinct',()=>{
  const privatePreview=buildBaleMiniAppPreview(config,'preview','compact','private');
  assert.equal(privatePreview.link,'https://ble.ir/example_bot?startapp=preview&mode=compact');
  assert.deepEqual(privatePreview.inlineKeyboard,{inline_keyboard:[[{text:config.button_text,web_app:{url:config.target_url}}]]});
  assert.deepEqual(privatePreview.replyKeyboard,{keyboard:[[{text:config.button_text,web_app:{url:config.target_url}}]]});
  const group=buildBaleMiniAppPreview(config,'','fullscreen','group');
  assert.deepEqual(group.inlineKeyboard,{inline_keyboard:[[{text:config.button_text,url:'https://ble.ir/example_bot?startapp&mode=fullscreen'}]]});
  assert.equal(group.replyKeyboard,null);
});
test('Named links use registered short name and supported compatibility query',()=>{
  assert.equal(buildBaleMiniAppPreview({...config,short_name:'spark'},'hello_123','compact').link,
    'https://ble.ir/example_bot/spark?startapp=hello_123');
});
test('Reject unsafe or malformed targets and sensitive-looking parameters',()=>{
  for (const url of ['http://miniapp.example.org','javascript:alert(1)','https://example.org@evil.example','https://example.org?token=abc','https://example.org/#token','https://example.org:8443/','https://127.0.0.1/','https://example..org','https://example.org/\\evil','https://example.org/%2f']) {
    assert.throws(()=>normalizeMiniAppConfig({...config,target_url:url}),url);
  }
  assert.throws(()=>buildBaleMiniAppPreview(config,'user@example.org'));
  assert.throws(()=>buildBaleMiniAppPreview({...config,bot_username:'foo/bar'}));
  assert.throws(()=>buildBaleMiniAppPreview({...config,short_name:'../auth'}));
  assert.throws(()=>buildBaleMiniAppPreview({...config,button_text:'x'.repeat(21)}));
});
