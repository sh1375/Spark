import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMeliRequest, parseMeliResult } from '../../supabase/functions/_shared/smsProviders/melipayamak.ts';

const connection={username:'test_user',api_key:'dummy-api-key',password:'do-not-use-password',token:'do-not-use-token',line_number:'50001234'};
const rec='900719925474099312';
const phone='09123456789',phone2='09351234567';
const envelope=(Value:unknown,RetStatus=1)=>({Value,RetStatus,StrRetStatus:'untrusted status'});
const build=(operation:string,input:Record<string,unknown>={})=>buildMeliRequest(connection,operation,input);
const form=(r:ReturnType<typeof build>)=>Object.fromEntries(new URLSearchParams(String(r.init.body)));
const json=(r:ReturnType<typeof build>)=>JSON.parse(String(r.init.body));
const assertRequest=(r:ReturnType<typeof build>,path:string,type:string)=>{
 assert.equal(r.url,'https://rest.payamak-panel.com'+path);
 assert.equal(r.init.method,'POST');
 assert.equal(r.init.redirect,'error');
 assert.equal(r.init.credentials,'omit');
 assert.equal((r.init.headers as Record<string,string>)['Content-Type'],type+'; charset=utf-8');
 assert.equal(new URL(r.url).search,'');
 assert.ok(!r.url.includes('dummy-api-key'));
};
test('fixed POST endpoints and write-only API-key authentication fields',()=>{
 const balance=build('balance');
 assertRequest(balance,'/api/SendSMS/GetCredit','application/x-www-form-urlencoded');
 assert.deepEqual(form(balance),{username:connection.username,password:connection.api_key});
 assert.throws(()=>buildMeliRequest({username:'u',password:'account-password'},'balance',{}),/MELI_API_KEY_REQUIRED/);
 assert.throws(()=>build('reseller_credit',{}),/MELI_OPERATION_UNSUPPORTED/);
 assert.throws(()=>build('balance',{url:'https://evil.invalid'}),/MELI_INPUT_FIELDS/);
 assert.throws(()=>buildMeliRequest({...connection,api_key:'x\ninvalid'},'balance',{}),/MELI_API_KEY_REQUIRED/);
});
test('price, individual send and same-text group send use documented form fields',()=>{
 const price=build('price',{irancellCount:1,mtnCount:2,text:'نمونه'});
 assertRequest(price,'/api/SendSMS/GetBasePrice','application/x-www-form-urlencoded');
 assert.equal(form(price).mtnCount,'2');
 const s=build('send',{to:'+989123456789',text:'آزمون & +'});
 assertRequest(s,'/api/SendSMS/SendSMS','application/x-www-form-urlencoded');
 assert.deepEqual(form(s),{username:connection.username,password:connection.api_key,to:phone,from:connection.line_number,text:'آزمون & +'});
 assert.equal(form(build('group_send',{to:[phone,'00989351234567'],text:'test'})).to,phone+','+phone2);
 assert.throws(()=>build('group_send',{to:[phone,'+989123456789'],text:'test'}),/MELI_DUPLICATE_RECIPIENT/);
 assert.throws(()=>build('group_send',{to:Array(101).fill(phone),text:'x'}),/MELI_RECIPIENT_LIMIT/);
 assert.throws(()=>build('send',{to:phone,text:'x',from:'50009999'}),/MELI_SENDER_MISMATCH/);
 assert.throws(()=>build('send',{to:'09123456789,09351234567',text:'x'}),/MELI_PHONE_INVALID/);
 assert.throws(()=>build('price',{irancellCount:100,mtnCount:1,text:'x'}),/MELI_RECIPIENT_LIMIT/);
});
test('corresponding texts use JSON arrays and reject inconsistent requests',()=>{
 const r=build('send_multiple',{to:[phone,phone2],text:['الف','ب']});
 assertRequest(r,'/api/SendSMS/SendMultipleSMS','application/json');
 assert.deepEqual(json(r),{username:connection.username,password:connection.api_key,to:[phone,phone2],from:connection.line_number,text:['الف','ب']});
 assert.throws(()=>build('send_multiple',{to:[phone,phone2],text:['one']}),/MELI_CORRESPONDING_LENGTH/);
});
test('approved pattern transport preserves leading zeros and local schedule contract',()=>{
 const p=build('pattern',{to:phone,bodyId:7,values:['001223','رایان']});
 assertRequest(p,'/api/SendSMS/BaseServiceNumber','application/x-www-form-urlencoded');
 assert.deepEqual(form(p),{username:connection.username,password:connection.api_key,to:phone,text:'001223;رایان',bodyId:'7'});
 const s=build('schedule_pattern',{to:phone,bodyId:'7',values:['001223'],scheduleDate:'2027-01-03 15:20:00'});
 assertRequest(s,'/api/SendSMS/BaseServiceNumberSchedule','application/x-www-form-urlencoded');
 assert.equal(form(s).scheduleDate,'2027-01-03T15:20:00');
 assert.throws(()=>build('pattern',{to:phone,bodyId:7,values:['one;extra']}),/MELI_PATTERN_VALUE_INVALID/);
 assert.throws(()=>build('pattern',{to:phone,bodyId:7,values:['https://example.org']}),/MELI_PATTERN_VALUE_INVALID/);
 assert.throws(()=>build('schedule_pattern',{to:phone,bodyId:7,values:['x'],scheduleDate:'2027-02-31T12:00:00'}),/MELI_SCHEDULE_INVALID/);
 assert.throws(()=>build('schedule_pattern',{to:phone,bodyId:7,values:['x'],scheduleDate:'2027-01-01T22:01:00'}),/MELI_SCHEDULE_WINDOW/);
});
test('new delivery REST contract uses only recID string, not authentication or unsafe number',()=>{
 const d=build('delivery',{recId:rec});
 assertRequest(d,'/api/SendSMS/GetDeliveries2','application/json');
 assert.deepEqual(json(d),{recID:rec});
 assert.throws(()=>build('delivery',{recId:Number(rec)}),/MELI_RECORD_ID_INVALID/);
 assert.throws(()=>build('delivery',{recId:'1 OR 1=1'}),/MELI_RECORD_ID_INVALID/);
});
test('Smart requests encode the indexed arrays present in official form examples',()=>{
 const backup={fromSupportOne:'30001234',fromSupportTwo:'20001234'};
 const s=build('smart_send',{to:phone,text:'x',...backup});
 assertRequest(s,'/api/SmartSMS/Send','application/x-www-form-urlencoded');
 assert.equal(form(s).fromSupportOne,backup.fromSupportOne);
 const m=build('smart_multiple',{to:[phone,phone2],text:['a','b'],...backup});
 assertRequest(m,'/api/SmartSMS/SendMultiple','application/x-www-form-urlencoded');
 assert.equal(form(m)['to[0]'],phone);assert.equal(form(m)['text[1]'],'b');
 const d=build('smart_delivery',{ids:[rec,'900719925474099313']});
 assertRequest(d,'/api/SmartSMS/GetDeliveries','application/x-www-form-urlencoded');
 assert.equal(form(d)['Ids[0]'],rec);
 assert.throws(()=>build('smart_send',{to:phone,text:'x',fromSupportOne:connection.line_number,fromSupportTwo:'20001234'}),/MELI_SMART_SENDER_DUPLICATE/);
});
test('pattern listing request is JSON and restricts status choices',()=>{
 const p=build('list_patterns',{keyword:'جلسه',status:1});
 assertRequest(p,'/api/ShareService/GetBodies','application/json');
 assert.deepEqual(json(p),{username:connection.username,password:connection.api_key,keyword:'جلسه',status:1});
 assert.throws(()=>build('list_patterns',{keyword:'x',status:5}),/MELI_PATTERN_STATUS_INVALID/);
});
test('HTTP success alone is not send success; large IDs are preserved and not marked delivered',()=>{
 assert.deepEqual(parseMeliResult('send',200,envelope(rec)),{ok:true,status:'accepted',messageId:rec});
 assert.deepEqual(parseMeliResult('send',200,envelope('2')),{ok:false,status:'rejected',code:'MELI_PROVIDER_2'});
 assert.equal(parseMeliResult('send',200,envelope('1')).status,'unknown');
 assert.equal(parseMeliResult('send',200,envelope(Number(rec))).status,'unknown');
 assert.equal(parseMeliResult('send',200,envelope(rec,0)).ok,false);
 assert.equal(parseMeliResult('send',200,{anything:rec}).ok,false);
 assert.equal(parseMeliResult('send',503,envelope(rec)).status,'http_error');
 assert.equal(parseMeliResult('pattern',200,envelope('1234567890')).ok,false);
 assert.equal(parseMeliResult('pattern',200,envelope(rec)).ok,true);
});
test('partial batch returns record IDs without recipients and never masks partial rejection',()=>{
 const r=parseMeliResult('group_send',200,envelope([rec,'35']));
 assert.equal(r.ok,false);assert.equal(r.status,'partial');
 assert.deepEqual(r.entries,[{status:'accepted',messageId:rec},{status:'rejected',code:'MELI_PROVIDER_35'}]);
 assert.equal(parseMeliResult('send_multiple',200,envelope(rec+',900719925474099313')).status,'accepted');
 assert.equal(parseMeliResult('smart_multiple',200,envelope('not-a-result')).ok,false);
});
test('delivery mapping distinguishes carrier acceptance and handset delivery',()=>{
 for(const n of [0,8,200,400])assert.equal(parseMeliResult('delivery',200,envelope(String(n))).status,'pending');
 assert.equal(parseMeliResult('delivery',200,envelope('1')).status,'delivered');
 assert.equal(parseMeliResult('delivery',200,envelope('35')).status,'failed');
 assert.equal(parseMeliResult('delivery',200,envelope('100')).status,'unknown');
 assert.equal(parseMeliResult('delivery',200,envelope('-1')).ok,false);
 const smart=parseMeliResult('smart_delivery',200,envelope([1,8,35,-1]));
 assert.equal(smart.status,'partial');
 assert.deepEqual(smart.entries,[{status:'delivered',code:'MELI_DELIVERY_1'},{status:'pending',code:'MELI_DELIVERY_8'},{status:'failed',code:'MELI_DELIVERY_35'},{status:'unknown',code:'MELI_DELIVERY_-1'}]);
});
test('balance/price are numeric with explicit units and no arbitrary provider text',()=>{
 assert.deepEqual(parseMeliResult('balance',200,envelope('0')).entries,{value:'0',unit:'provider_balance'});
 assert.deepEqual(parseMeliResult('price',200,envelope('1243.5')).entries,{value:'1243.5',unit:'IRR'});
 assert.equal(parseMeliResult('balance',200,envelope('-110')).ok,false);
 assert.equal(parseMeliResult('price',200,envelope('secret 09123456789')).ok,false);
});
test('pattern responses minimize fields and validate nested status and records',()=>{
 const result=parseMeliResult('list_patterns',200,{MyBase:envelope('1'),Data:[{BodyID:12345,BodyStatus:1,Title:'could be private',Body:'نام {0} و شماره {1}',Description:'secret'}]});
 assert.deepEqual(result,{ok:true,status:'ok',entries:[{bodyId:'12345',bodyStatus:1,variableCount:2}]});
 assert.deepEqual(parseMeliResult('list_patterns',200,{MyBase:envelope('1'),Data:[]}),{ok:true,status:'ok',entries:[]});
 assert.equal(parseMeliResult('list_patterns',200,{MyBase:envelope('-7',35),Data:[]}).ok,false);
 assert.equal(parseMeliResult('list_patterns',200,{MyBase:envelope('1'),Data:[{BodyID:1,BodyStatus:99}]}).ok,false);
 assert.equal(JSON.stringify(parseMeliResult('send',200,{RetStatus:35,Value:'dummy-api-key/09123456789'})).includes('dummy-api-key'),false);
});
