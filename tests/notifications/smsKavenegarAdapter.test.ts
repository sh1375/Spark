import test from 'node:test';
import assert from 'node:assert/strict';
import { buildKavenegarRequest, parseKavenegarResult } from '../../supabase/functions/_shared/smsProviders/kavenegar.ts';

const connection = { api_key:'synthetic_kavenegar_key',line_number:'10004346' };
const response = (entries:unknown, code=200) => ({return:{status:code,message:'DO_NOT_LEAK_PRIVATE_TEXT'},entries});
const form = (request: ReturnType<typeof buildKavenegarRequest>) => new URLSearchParams(String(request.init.body));

test('fixed TLS origin and read-only account diagnostics; no arbitrary operation or mutation',()=>{
  const info=buildKavenegarRequest(connection,'account-info',{});
  assert.equal(info.url,'https://api.kavenegar.com/v1/synthetic_kavenegar_key/account/info.json');
  assert.equal(info.init.method,'GET'); assert.equal(info.init.body,undefined);
  assert.equal(info.init.redirect,'error'); assert.equal(info.init.cache,'no-store');
  const config=buildKavenegarRequest(connection,'account-config',{});
  assert.equal(config.url,'https://api.kavenegar.com/v1/synthetic_kavenegar_key/account/config.json');
  assert.equal(config.init.method,'GET'); assert.equal(config.init.body,undefined);
  assert.throws(()=>buildKavenegarRequest(connection,'account-config',{debugmode:'enabled'}),/KAVENEGAR_INVALID_INPUT/);
  assert.throws(()=>buildKavenegarRequest(connection,'../../sms/send',{}),/KAVENEGAR_OPERATION_UNSUPPORTED/);
  assert.throws(()=>buildKavenegarRequest({...connection,api_key:'bad/key?foo=secret'},'account-info',{}),e=>e instanceof Error && e.message==='KAVENEGAR_INVALID_INPUT');
  assert.throws(()=>buildKavenegarRequest({username:'u',password:'p'},'account-info',{}),/KAVENEGAR_INVALID_INPUT/);
});
test('POST form encodes plain SMS; preserves long local IDs and does not place phone or message in the URL',()=>{
  const request=buildKavenegarRequest(connection,'send',{receptor:['09123456789','+989121234567'],message:'متن تست & = + ? /',localid:['9223372036854775807','9007199254740993']});
  assert.equal(request.url,'https://api.kavenegar.com/v1/synthetic_kavenegar_key/sms/send.json');
  assert.equal(request.init.method,'POST');
  assert.equal(form(request).get('message'),'متن تست & = + ? /');
  assert.equal(form(request).get('receptor'),'09123456789,09121234567');
  assert.equal(form(request).get('sender'),'10004346');
  assert.equal(form(request).get('localid'),'9223372036854775807,9007199254740993');
  assert.throws(()=>buildKavenegarRequest(connection,'send',{recipient:'09123456789',message:'x',localid:9007199254740993}),/KAVENEGAR_INVALID_INPUT/);
  assert.throws(()=>buildKavenegarRequest(connection,'send',{recipient:'09123456789',message:'x'.repeat(1801)}),/KAVENEGAR_INVALID_INPUT/);
  assert.throws(()=>buildKavenegarRequest(connection,'send',{recipient:Array(201).fill('09123456789'),message:'x'}),/KAVENEGAR_INVALID_INPUT/);
  assert.throws(()=>buildKavenegarRequest(connection,'send',{recipient:'09123456789',receptor:'09121234567',message:'x'}),/KAVENEGAR_INVALID_INPUT/);
});
test('group POST uses JSON form arrays and conservative batch/idempotency rules',()=>{
  const request=buildKavenegarRequest(connection,'send-group',{recipients:['09123456789','09121234567'],messages:['one','دو'],localmessageids:['9007199254740993','9223372036854775807']});
  assert.equal(request.url,'https://api.kavenegar.com/v1/synthetic_kavenegar_key/sms/sendarray.json');
  assert.equal(request.init.method,'POST');
  assert.deepEqual(JSON.parse(form(request).get('receptor')!),['09123456789','09121234567']);
  assert.deepEqual(JSON.parse(form(request).get('sender')!),['10004346','10004346']);
  assert.deepEqual(JSON.parse(form(request).get('message')!),['one','دو']);
  assert.equal(form(request).get('localmessageids'),'9007199254740993,9223372036854775807');
  assert.throws(()=>buildKavenegarRequest(connection,'send-group',{recipients:['09123456789','09121234567'],messages:['one'],localIds:['1','2']}),/KAVENEGAR_INVALID_INPUT/);
  assert.throws(()=>buildKavenegarRequest(connection,'send-group',{recipients:['09123456789','09121234567'],messages:['one','two'],localIds:['1','1']}),/KAVENEGAR_INVALID_INPUT/);
});
test('pattern delivery is SMS-only with authorized template name and strict token bounds',()=>{
  const request=buildKavenegarRequest(connection,'lookup',{recipient:'09123456789',template:'loginOtp',token:'123456',token10:'یک دو سه چهار پنج شش'});
  assert.equal(request.url,'https://api.kavenegar.com/v1/synthetic_kavenegar_key/verify/lookup.json');
  assert.equal(request.init.method,'POST');
  assert.equal(form(request).get('token'),'123456');
  assert.equal(form(request).get('type'),'sms');
  assert.equal(form(request).get('token10'),'یک دو سه چهار پنج شش');
  for(const payload of [
    {recipient:'02112345678',template:'loginOtp',token:'123456'},
    {recipient:'09123456789',template:'loginOtp',token:'123456',type:'call'},
    {recipient:'09123456789',template:'loginOtp',token:'12 34'},
    {recipient:'09123456789',template:'unsafe_template',token:'123456'},
    {recipient:'09123456789',template:'loginOtp',token:'123456',token10:'one two three four five six seven'},
    {recipient:'09123456789',template:'loginOtp',token:'x'.repeat(101)},
    {recipient:'09123456789',template:'loginOtp',token:'123456',localid:'1'},
  ]) assert.throws(()=>buildKavenegarRequest(connection,'lookup',payload),/KAVENEGAR_INVALID_INPUT/);
});
test('delivery queries preserve 64-bit IDs, enforce limits and bounded read-only filters',()=>{
  const r=buildKavenegarRequest(connection,'delivery',{messageIds:['9223372036854775807','9007199254740993']});
  assert.equal(r.init.method,'GET');
  assert.equal(new URL(r.url).pathname,'/v1/synthetic_kavenegar_key/sms/status.json');
  assert.equal(new URL(r.url).searchParams.get('messageid'),'9223372036854775807,9007199254740993');
  assert.throws(()=>buildKavenegarRequest(connection,'delivery',{messageid:'9223372036854775808'}),/KAVENEGAR_INVALID_INPUT/);
  assert.throws(()=>buildKavenegarRequest(connection,'delivery',{messageIds:Array(501).fill('1')}),/KAVENEGAR_INVALID_INPUT/);
  assert.equal(new URL(buildKavenegarRequest(connection,'delivery-by-local-id',{localId:'7'}).url).pathname,'/v1/synthetic_kavenegar_key/sms/statuslocalmessageid.json');
  const end=Math.floor(Date.now()/1000), start=end-3600;
  assert.equal(new URL(buildKavenegarRequest(connection,'count-outbox',{startdate:start,enddate:end,status:10}).url).pathname,'/v1/synthetic_kavenegar_key/sms/countoutbox.json');
  assert.equal(new URL(buildKavenegarRequest(connection,'count-inbox',{startdate:start,enddate:end,isread:0}).url).pathname,'/v1/synthetic_kavenegar_key/sms/countinbox.json');
  assert.throws(()=>buildKavenegarRequest(connection,'count-outbox',{startDate:start-100000,endDate:end}),/KAVENEGAR_INVALID_INPUT/);
  assert.throws(()=>buildKavenegarRequest(connection,'count-outbox',{startDate:end-4*86400}),/KAVENEGAR_INVALID_INPUT/);
  assert.throws(()=>buildKavenegarRequest(connection,'receive',{linenumber:'10004346',isread:0}),/KAVENEGAR_OPERATION_UNSUPPORTED/);
  assert.throws(()=>buildKavenegarRequest(connection,'templates',{apiKey:'other-account'}),/KAVENEGAR_INVALID_INPUT/);
});
test('strict response envelope; send acceptance differs from delivery and projection strips sensitive text',()=>{
  const row={messageid:'9223372036854775807',status:4,message:'secret OTP 123456',statustext:'DO_NOT_LEAK_PRIVATE_TEXT',sender:'10004346',receptor:'09123456789',cost:120};
  const accepted=parseKavenegarResult('send',200,response([row]));
  assert.equal(accepted.ok,true); assert.equal(accepted.status,'accepted');
  assert.equal(accepted.messageId,'9223372036854775807');
  assert.deepEqual(accepted.entries,[{messageId:'9223372036854775807',status:'operator-sent',code:'4',costRial:'120'}]);
  assert.doesNotMatch(JSON.stringify(accepted),/09123456789|secret OTP|DO_NOT_LEAK_PRIVATE_TEXT|10004346/);
  const delivered=parseKavenegarResult('delivery',200,response([{...row,status:10}]));
  assert.equal(delivered.status,'delivered');
  assert.equal(parseKavenegarResult('delivery',200,response([{...row,status:100}])).status,'unknown');
  assert.equal(parseKavenegarResult('send',200,response([{...row,messageid:9007199254740993}])).ok,false);
  assert.equal(parseKavenegarResult('send',200,response([{...row,status:14}])).ok,false);
  assert.equal(parseKavenegarResult('send',503,response([row])).ok,false);
  assert.deepEqual(parseKavenegarResult('send',200,response([row],403)),{ok:false,status:'rejected',code:'403'});
  assert.deepEqual(parseKavenegarResult('send',200,response([row],607)),{ok:false,status:'rejected',code:'607'});
  assert.equal(parseKavenegarResult('send',200,{entries:[row]}).status,'unknown');
});
test('read-only diagnostics only project narrow schema and approved template metadata',()=>{
  assert.deepEqual(parseKavenegarResult('account-info',200,response({remaincredit:1500000,expiredate:1740000000,type:'master',apiKey:'secret'})).entries,{remaincredit:'1500000',expiredate:'1740000000',type:'master'});
  assert.deepEqual(parseKavenegarResult('config',200,response({apilogs:'justfaults',debugmode:'disabled',resendfailed:'true',mincreditalarm:'50000',defaultsender:'09123456789'})).entries,{apilogs:'justfaults',debugmode:'disabled',resendfailed:'enabled',mincreditalarm:'50000',defaultsenderConfigured:true});
  assert.deepEqual(parseKavenegarResult('templates',200,response([
    {id:1,name:'loginOtp',approvalStatus:'Approved',sendPriority:'SMS',smsMessage:'OTP text'},
    {id:2,name:'PendingOtp',approvalStatus:'PendingReview',smsMessage:'private'},
  ])).entries,[{id:'1',name:'loginOtp',approvalStatus:'Approved',sendPriority:'SMS'}]);
  assert.deepEqual(parseKavenegarResult('count-inbox',200,response([{startdate:1,enddate:2,sumcount:3,message:'private'}])).entries,{startdate:'1',enddate:'2',sumcount:'3'});
});
