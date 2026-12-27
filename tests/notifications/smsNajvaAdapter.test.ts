import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildNajvaRequest,parseNajvaResult} from '../../supabase/functions/_shared/smsProviders/najva.ts';

const connection={api_key:'synthetic_api_key',line_number:'10001234'};
const ok=(entries:unknown)=>({return:{status:200,message:'synthetic message'},entries});
test('health is public liveness and balance uses the documented v1 path',()=>{
  assert.equal(buildNajvaRequest({},'health',{}).url,'https://sms.najva.com/health');
  const balance=buildNajvaRequest(connection,'balance',{});
  assert.equal(balance.url,'https://sms.najva.com/v1/synthetic_api_key/balance.json');
  assert.equal(balance.init.method,'GET');assert.equal(balance.init.redirect,'error');
  assert.equal(parseNajvaResult('health',200,{}).status,'reachable');
  assert.deepEqual(parseNajvaResult('balance',200,ok({balance:'9223372036854775807'})).entries,{balance:'9223372036854775807'});
});
test('v1 send uses query params and safely normalizes, encodes and confines paths',()=>{
  const send=buildNajvaRequest(connection,'send',{receptor:'+989000000001',message:'hello & test? #',localid:'123'});
  const url=new URL(send.url);
  assert.equal(url.origin,'https://sms.najva.com');
  assert.equal(url.pathname,'/v1/synthetic_api_key/sms/send.json');
  assert.equal(url.searchParams.get('receptor'),'09000000001');
  assert.equal(url.searchParams.get('message'),'hello & test? #');
  assert.equal(url.searchParams.get('sender'),'10001234');
  assert.equal(send.init.body,undefined);
  assert.throws(()=>buildNajvaRequest({api_key:'../other'},'balance',{}));
  assert.throws(()=>buildNajvaRequest(connection,'https://other.invalid',{}));
  assert.throws(()=>buildNajvaRequest(connection,'send',{receptor:'1234',message:'test'}));
  assert.throws(()=>buildNajvaRequest(connection,'send',{receptor:'09000000001',message:'test',url:'https://other.invalid'}));
});
test('v1 lookup validates template, receiver and token whitespace',()=>{
  const request=buildNajvaRequest(connection,'pattern',{recipient:'09000000001',template:'otp_test',token:'123456',token10:'hello test'});
  const url=new URL(request.url);assert.equal(url.pathname,'/v1/synthetic_api_key/verify/lookup.json');
  assert.equal(url.searchParams.get('token'),'123456');
  assert.throws(()=>buildNajvaRequest(connection,'pattern',{recipient:'09000000001',template:'otp_test',token:'12 34'}));
  assert.throws(()=>buildNajvaRequest(connection,'pattern',{recipient:'09000000001',template:'otp_test',token:'123456',token2:'x'.repeat(101)}));
});
test('fixed v2 endpoints use Bearer rather than query credentials',()=>{
  const request=buildNajvaRequest(connection,'group',{receivers:['09000000001','+989000000002'],message:'test'});
  assert.equal(request.url,'https://sms.najva.com/v2/sms/send');
  assert.equal(new Headers(request.init.headers).get('authorization'),'Bearer synthetic_api_key');
  assert.deepEqual(JSON.parse(String(request.init.body)),{sender:'10001234',receivers:['09000000001','09000000002'],message:'test'});
  assert.throws(()=>buildNajvaRequest(connection,'group',{receivers:['09000000001','+989000000001'],message:'test'}));
  const p2p=buildNajvaRequest(connection,'p2p',{messages:[{receiver:'09000000001',message:'a'}]});
  assert.equal(p2p.url,'https://sms.najva.com/v2/sms/send-p2p');
  const ids=['18446744073709551615','123'];
  assert.deepEqual(JSON.parse(String(buildNajvaRequest(connection,'status',{messageids:ids}).init.body)),{messageids:ids});
  assert.throws(()=>buildNajvaRequest(connection,'status',{messageids:[Number.MAX_SAFE_INTEGER+1]}));
  assert.throws(()=>buildNajvaRequest(connection,'status',{messageids:['18446744073709551616']}));
});
test('v1 status/select/count reports are bounded and use no unapproved read mutation',()=>{
  const url=new URL(buildNajvaRequest(connection,'delivery',{messageids:['1','2']}).url);
  assert.equal(url.pathname,'/v1/synthetic_api_key/sms/status.json');assert.equal(url.searchParams.get('messageid'),'1,2');
  const local=new URL(buildNajvaRequest(connection,'status_local',{localid:'123'}).url);
  assert.equal(local.pathname,'/v1/synthetic_api_key/sms/statuslocalmessageid.json');
  assert.equal(new URL(buildNajvaRequest(connection,'select',{messageId:'123'}).url).pathname,'/v1/synthetic_api_key/sms/select.json');
  const count=new URL(buildNajvaRequest(connection,'count_inbox',{startdate:1700000000,enddate:1700000100,isread:1}).url);
  assert.equal(count.pathname,'/v1/synthetic_api_key/sms/countinbox.json');assert.equal(count.searchParams.get('isread'),'1');
  assert.throws(()=>buildNajvaRequest(connection,'receive',{isread:0}));
});
test('acceptance and delivery are distinct, response projection excludes sensitive fields',()=>{
  const payload=ok([{messageid:'18446744073709551615',status:1,receptor:'09000000001',message:'secret',statustext:'secret',sender:'10001234',cost:5}]);
  const send=parseNajvaResult('send',200,payload);
  assert.equal(send.ok,true);assert.equal(send.status,'accepted');assert.equal(send.messageId,'18446744073709551615');
  assert.deepEqual(send.entries,[{messageId:'18446744073709551615',providerStatus:1,status:'queued'}]);
  assert.equal(parseNajvaResult('delivery',200,payload).status,'queued');
  assert.equal(parseNajvaResult('delivery',200,ok([{messageid:'123',status:10}])).status,'delivered');
  const partial=parseNajvaResult('group',200,ok([{messageid:'123',status:1},{messageid:0,status:15}]));
  assert.equal(partial.status,'partial');assert.equal(partial.ok,false);
  assert.equal(parseNajvaResult('status',200,ok([{messageid:'123',status:100}])).status,'unknown');
});
test('malformed, unsafe, mismatched and uncertain results cannot be interpreted as accepted',()=>{
  for(const body of [null,ok([]),ok([{status:1}]),ok([{messageid:Number.MAX_SAFE_INTEGER+1,status:1}])]){
    const result=parseNajvaResult('send',200,body);assert.equal(result.ok,false);assert.equal(result.status,'unknown');
  }
  assert.equal(parseNajvaResult('send',503,{}).status,'unknown');
  assert.equal(parseNajvaResult('send',429,{}).status,'unknown');
  assert.equal(parseNajvaResult('send',418,{return:{status:418,message:'private provider details'}}).code,'NAJVA_418');
  assert.equal(parseNajvaResult('send',200,{return:{status:418,message:'secret'}}).status,'unknown');
  assert.equal(parseNajvaResult('send',200,ok([{messageid:0,status:0}])).status,'rejected');
});
