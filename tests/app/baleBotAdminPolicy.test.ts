import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBaleAdminParams as normalize, projectBaleAdminResult as project, readBoundedJson } from '../../supabase/functions/_shared/baleBotAdminPolicy.ts';
import { baleBotApiUrl } from '../../supabase/functions/_shared/baleUrls.ts';

test('Bale bot API has finite origin and allowlist, not a generic provider proxy',()=>{
 assert.equal(baleBotApiUrl('123:abc','sendDocument'),'https://tapi.bale.ai/bot123:abc/sendDocument');
 for(const method of ['getWalletBalance','sendInvoice','banChatMember','../sendMessage','__proto__'])assert.equal(baleBotApiUrl('123:abc',method),null);
 assert.equal(baleBotApiUrl('123:abc/../../secret','getMe'),null);
 assert.equal(normalize('getMe',{url:'https://example.com'}),null);
});
test('Bale administrator validates explicit recipients, text and media file identifiers',()=>{
 assert.deepEqual(normalize('sendMessage',{chat_id:'-12345',text:'*پیام*'}),{chat_id:'-12345',text:'*پیام*'});
 assert.equal(normalize('sendMessage',{chat_id:'bad-target',text:'message'}),null);
 assert.equal(normalize('sendMessage',{chat_id:'1',text:'x'.repeat(4097)}),null);
 assert.equal(normalize('sendMessage',{chat_id:'1',text:'hello',parse_mode:'HTML'}),null);
 assert.deepEqual(normalize('sendDocument',{chat_id:'@channel',document:'file_123',caption:'test'}),{chat_id:'@channel',document:'file_123',caption:'test'});
 assert.equal(normalize('sendDocument',{chat_id:'1',document:'https://example.com/file'}),null);
 assert.equal(normalize('sendPhoto',{chat_id:'1',photo:'attach://file'}),null);
});
test('Only safe, supported inline buttons and documented command/profile parameters pass',()=>{
 const make=(b:Record<string,unknown>)=>({chat_id:'123',text:'test',reply_markup:{inline_keyboard:[[b]]}});
 assert.ok(normalize('sendMessage',make({text:'Open',url:'https://example.com/'})));
 assert.ok(normalize('sendMessage',make({text:'Copy',copy_text:{text:'public value'}})));
 assert.equal(normalize('sendMessage',make({text:'Open',url:'javascript:alert(1)'})),null);
 assert.equal(normalize('sendMessage',make({text:'Open',url:'https://name:pass@example.com/'})),null);
 assert.equal(normalize('sendMessage',make({text:'Open',url:'https://example.com/',callback_data:'abc'})),null);
 assert.deepEqual(normalize('setMyCommands',{commands:[{command:'start',description:'شروع'}]}),{commands:[{command:'start',description:'شروع'}]});
 assert.equal(normalize('setMyCommands',{commands:[{command:'/start',description:'شروع'}]}),null);
 assert.equal(normalize('setMyCommands',{commands:[],scope:{type:'default'}}),null);
 assert.equal(normalize('setMyName',{name:''}),null);
 assert.deepEqual(normalize('setMyDescription',{description:''}),{description:''});
});
test('Diagnostic update projection never returns text, contact data, link nonce or sender',()=>{
 const sample={update_id:7,message:{chat:{id:123,type:'private',first_name:'private name'},text:'/start private_nonce',from:{id:123},contact:{phone_number:'private number'}}};
 assert.deepEqual(normalize('getUpdates',{}),{limit:20,timeout:0});
 assert.equal(normalize('getUpdates',{offset:-50}),null);
 assert.deepEqual(project('getUpdates',[sample]),[{message:{chat:{id:123,type:'private'}}}]);
 assert.deepEqual(project('sendMessage',{message_id:92,chat:{id:123},text:'private'}),{message_id:92});
 assert.equal(project('setMyName',false),null);
});
test('Bounded JSON accepts small requests and rejects oversized and malformed responses',async()=>{
 assert.deepEqual(await readBoundedJson(new Response('{"ok":true}'),32),{ok:true});
 await assert.rejects(readBoundedJson(new Response('x'.repeat(64)),32),/BODY_TOO_LARGE/);
 await assert.rejects(readBoundedJson(new Response('invalid'),32));
});