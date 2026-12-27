import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildSmsIrRequest,parseSmsIrResult} from '../../supabase/functions/_shared/smsProviders/smsir.ts';

const connection={api_key:'synthetic_smsir_api_key',line_number:'10001234'};
const ok=(data:unknown)=>({status:1,message:'synthetic provider message',data});
const packId='11111111-2222-3333-4444-555555555555';
test('credit and line checks are authenticated, fixed origin, no redirects',()=>{
  const credit=buildSmsIrRequest(connection,'health',{});
  assert.equal(credit.url,'https://api.sms.ir/v1/credit');
  assert.equal(credit.init.method,'GET');assert.equal(credit.init.redirect,'error');
  assert.equal(new Headers(credit.init.headers).get('x-api-key'),'synthetic_smsir_api_key');
  assert.equal(buildSmsIrRequest(connection,'lines',{}).url,'https://api.sms.ir/v1/line');
  assert.equal(parseSmsIrResult('health',200,ok(165.3)).status,'connected');
  assert.deepEqual(parseSmsIrResult('balance',200,ok('165.3')).entries,{balance:'165.3'});
  assert.throws(()=>buildSmsIrRequest({api_key:'x\r\nX-Evil: foo'},'balance',{}));
  assert.throws(()=>buildSmsIrRequest(connection,'https://other.invalid',{}));
});
test('single/group bulk and p2p use correct JSON shape and provider 100-recipient limit',()=>{
  const send=buildSmsIrRequest(connection,'send',{phone:'+989000000001',message:'hello'});
  assert.equal(send.url,'https://api.sms.ir/v1/send/bulk');
  assert.deepEqual(JSON.parse(String(send.init.body)),{lineNumber:10001234,messageText:'hello',mobiles:['09000000001'],sendDateTime:null});
  const group=buildSmsIrRequest(connection,'group',{receivers:['09000000001','9000000002'],message:'test'});
  assert.deepEqual(JSON.parse(String(group.init.body)).mobiles,['09000000001','09000000002']);
  assert.throws(()=>buildSmsIrRequest(connection,'group',{receivers:['09000000001','+989000000001'],message:'test'}));
  assert.throws(()=>buildSmsIrRequest(connection,'group',{receivers:Array(101).fill('09000000001'),message:'test'}));
  assert.throws(()=>buildSmsIrRequest(connection,'send',{phone:'09000000001',message:'test',sender:'1000oops'}));
  const p2p=buildSmsIrRequest(connection,'p2p',{messages:[{receiver:'09000000001',message:'a'}]});
  assert.equal(p2p.url,'https://api.sms.ir/v1/send/likeToLike');
  assert.deepEqual(JSON.parse(String(p2p.init.body)),{lineNumber:10001234,messageTexts:['a'],mobiles:['09000000001'],sendDateTime:null});
  assert.throws(()=>buildSmsIrRequest(connection,'p2p',{mobiles:['09000000001'],messageTexts:['a','b']}));
  assert.throws(()=>buildSmsIrRequest(connection,'send',{phone:'09000000001',message:'test',sendDateTime:1}));
});
test('verify uses dedicated template id and validates parameter limit',()=>{
  const verify=buildSmsIrRequest(connection,'pattern',{mobile:'09000000001',templateId:'123456',parameters:[{name:'CODE',value:'1234'}]});
  assert.equal(verify.url,'https://api.sms.ir/v1/send/verify');
  assert.deepEqual(JSON.parse(String(verify.init.body)),{mobile:'09000000001',templateId:123456,parameters:[{name:'CODE',value:'1234'}]});
  assert.throws(()=>buildSmsIrRequest(connection,'pattern',{mobile:'09000000001',templateId:123456,parameters:[{name:'CODE',value:'x'.repeat(26)}]}));
  assert.throws(()=>buildSmsIrRequest(connection,'pattern',{mobile:'09000000001',templateId:123456,parameters:[{name:'CODE',value:'x'},{name:'code',value:'x'}]}));
});
test('safe reports validate identifiers and bounded pages, exclude consuming/mutating methods',()=>{
  assert.equal(buildSmsIrRequest(connection,'delivery',{messageId:'9223372036854775807'}).url,'https://api.sms.ir/v1/send/9223372036854775807');
  assert.throws(()=>buildSmsIrRequest(connection,'delivery',{messageId:Number.MAX_SAFE_INTEGER+1}));
  assert.equal(buildSmsIrRequest(connection,'pack',{packId}).url,'https://api.sms.ir/v1/send/pack/'+packId);
  assert.throws(()=>buildSmsIrRequest(connection,'pack',{packId:'../send'}));
  assert.equal(buildSmsIrRequest(connection,'templates',{status:2}).url,'https://api.sms.ir/v1/templates?pageNumber=1&pageSize=25&status=2');
  assert.throws(()=>buildSmsIrRequest(connection,'outbox_archive',{}));
  assert.throws(()=>buildSmsIrRequest(connection,'outbox_live',{pageSize:101}));
  for(const name of ['receive_latest','cancel','template_create','template_update','legacy_send'])assert.throws(()=>buildSmsIrRequest(connection,name,{}));
});
test('send success is accepted only with valid IDs and zero/null are partial/rejected',()=>{
  const result=parseSmsIrResult('send',200,ok({packId,messageIds:['9223372036854775807'],cost:1,receptor:'09000000001'}));
  assert.equal(result.ok,true);assert.equal(result.status,'accepted');assert.equal(result.messageId,'9223372036854775807');
  assert.deepEqual(result.entries,{packId,results:[{messageId:'9223372036854775807',status:'accepted'}]});
  assert.equal(parseSmsIrResult('group',200,ok({packId,messageIds:[123,0,null]})).status,'partial');
  assert.equal(parseSmsIrResult('send',200,ok({packId,messageIds:[0]})).ok,false);
  assert.equal(parseSmsIrResult('send',200,ok({packId,messageIds:[null]})).status,'rejected');
  assert.equal(parseSmsIrResult('pattern',200,ok({messageId:123})).status,'accepted');
});
test('delivery codes and provider rejection are distinct; sensitive report fields omitted',()=>{
  const row={messageId:123,deliveryState:1,mobile:9000000001,messageText:'private text',lineNumber:10001234};
  assert.deepEqual(parseSmsIrResult('delivery',200,ok(row)).entries,[{messageId:'123',providerStatus:1,status:'delivered'}]);
  assert.equal(parseSmsIrResult('delivery',200,ok({...row,deliveryState:3})).status,'processing');
  assert.equal(parseSmsIrResult('delivery',200,ok({...row,deliveryState:7})).status,'blocked');
  assert.equal(parseSmsIrResult('delivery',200,ok({...row,deliveryState:null})).status,'pending');
  assert.equal(parseSmsIrResult('send',400,{status:102,message:'private error'}).code,'SMSIR_102');
  assert.equal(parseSmsIrResult('send',500,{}).status,'unknown');
  assert.equal(parseSmsIrResult('send',429,{}).status,'unknown');
  assert.equal(parseSmsIrResult('send',200,ok({packId,messageIds:[Number.MAX_SAFE_INTEGER+1]})).status,'unknown');
  assert.deepEqual(parseSmsIrResult('template',200,ok({id:123,type:1,status:2,parameters:[{name:'CODE',description:'private'}],templateText:'private'})).entries,{id:'123',type:1,status:2,parameters:['CODE']});
  assert.deepEqual(parseSmsIrResult('inbox_live',200,ok([{messageText:'private',mobile:9000000001,receivedDateTime:1700000000}])).entries,[{receivedDateTime:1700000000}]);
});
