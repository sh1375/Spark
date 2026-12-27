import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRahyabRequest, parseRahyabResult, buildRahyabRestRequest, parseRahyabRestResult, RAHYAB_LIMITS } from '../../supabase/functions/_shared/smsProviders/rahyab.ts';

const c={token:'synthetic_private_token',username:'olduser',password:'oldpassword',line_number:'10004346'};
const endpoint='https://rahyabbulk.ir:8443/WebService/SMS.asmx';
const ns='http://tempuri.org/';
const env='http://schemas.xmlsoap.org/soap/envelope/';
const escape=(s:string)=>s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
const soap=(method:string,result:string)=>'<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="'+env+'"><soap:Body><'+method+'Response xmlns="'+ns+'"><'+method+'Result>'+escape(result)+'</'+method+'Result></'+method+'Response></soap:Body></soap:Envelope>';
const form=(r:ReturnType<typeof buildRahyabRestRequest>)=>new URLSearchParams(String(r.init.body));

test('SOAP endpoint/namespace/action fixed; hello has no authentication and account read masks password by token',()=>{
  const hello=buildRahyabRequest(c,'hello-world',{});
  assert.equal(hello.url,endpoint);
  assert.equal(hello.init.method,'POST');
  assert.equal(hello.init.redirect,'error');
  assert.equal(hello.init.cache,'no-store');
  assert.doesNotMatch(String(hello.init.body),/synthetic_private_token|oldpassword|uUsername/);
  const info=buildRahyabRequest(c,'account-info',{});
  assert.equal(info.url,endpoint);
  assert.equal((info.init.headers as Record<string,string>).SOAPAction,'"http://tempuri.org/doGetInfo"');
  assert.match(String(info.init.body),/<uUsername>synthetic_private_token<\/uUsername><uPassword>aBcD1<\/uPassword>/);
  assert.doesNotMatch(String(info.init.body),/olduser|oldpassword/);
  assert.throws(()=>buildRahyabRequest(c,'account-info',{url:'https://example.invalid'}),/RAHYAB_INVALID_INPUT/);
  assert.throws(()=>buildRahyabRequest(c,'doSendService',{}),/RAHYAB_OPERATION_UNSUPPORTED/);
  assert.throws(()=>buildRahyabRequest(c,'doReceiveSMSByFlag',{}),/RAHYAB_OPERATION_UNSUPPORTED/);
  assert.throws(()=>buildRahyabRequest(c,'doGetShortCodeInfo',{}),/RAHYAB_OPERATION_UNSUPPORTED/);
  assert.throws(()=>buildRahyabRequest(c,'doSendSMSArrayC',{}),/RAHYAB_OPERATION_UNSUPPORTED/);
});
test('SOAP bulk scalar send escapes XML, fixes mandatory defaults, bounds input and rejects unsafe long IDs',()=>{
  const req=buildRahyabRequest(c,'send',{mobiles:['09123456789','+989121234567'],message:'متن <x>& "\' تست'});
  const body=String(req.init.body);
  assert.match(body,/<uCellphones>09123456789;09121234567<\/uCellphones>/);
  assert.match(body,/<uMessage>متن &lt;x&gt;&amp; &quot;&apos; تست<\/uMessage>/);
  assert.match(body,/<uFarsi>true<\/uFarsi><uTopic>false<\/uTopic><uFlash>false<\/uFlash><uUDH><\/uUDH>/);
  assert.throws(()=>buildRahyabRequest(c,'send',{recipient:'09123456789',message:'x'.repeat(1601)}),/RAHYAB_INVALID_INPUT/);
  assert.throws(()=>buildRahyabRequest(c,'send',{recipient:'09123456789',message:'x',serviceId:'9'}),/RAHYAB_INVALID_INPUT/);
  assert.throws(()=>buildRahyabRequest(c,'send',{recipient:'02112345678',message:'x'}),/RAHYAB_INVALID_INPUT/);
  assert.throws(()=>buildRahyabRequest(c,'send',{recipient:'09123456789',message:'bad\u0000xml'}),/RAHYAB_INVALID_INPUT/);
  assert.throws(()=>buildRahyabRequest(c,'send',{recipients:Array.from({length:100},(_,i)=>'09120000'+String(i).padStart(3,'0')),message:'x'}),/RAHYAB_INVALID_INPUT/);
  assert.throws(()=>buildRahyabRequest(c,'delivery',{messageId:9007199254740993}),/RAHYAB_INVALID_INPUT/);
  assert.throws(()=>buildRahyabRequest(c,'delivery',{messageId:'9223372036854775808'}),/RAHYAB_INVALID_INPUT/);
});
test('delivery, older lookup and client ID reconciliation use exact username-only SOAP fields',()=>{
  const ids=['9223372036854775807','9007199254740993'];
  for(const [operation,action,param] of [['delivery','doGetDelivery','uReturnIDs'],['delivery-older','doGetDeliveryOlder','uReturnIDs'],['delivery-by-local-id','doCheckClientID','uClientIDs']] as const){
    const req=buildRahyabRequest(c,operation,operation==='delivery-by-local-id'?{clientIds:ids}:{returnIds:ids});
    assert.equal((req.init.headers as Record<string,string>).SOAPAction,'"http://tempuri.org/'+action+'"');
    assert.match(String(req.init.body),new RegExp('<'+param+'>'+ids.join(';')+'</'+param+'>'));
    assert.doesNotMatch(String(req.init.body),/uPassword|aBcD1|oldpassword/);
  }
  assert.equal(RAHYAB_LIMITS.maxItems,100);
  assert.equal(RAHYAB_LIMITS.olderDeliveryMinMs,3100);
});
test('SOAP acceptance verifies exact ReturnIDs cardinality; never claims delivered or leaks provider prose',()=>{
  const result=parseRahyabResult('send',200,soap('doSendSMS','Send OK.<ReturnIDs>9223372036854775807;9007199254740993</ReturnIDs>'),{expectedRecipients:2});
  assert.equal(result.ok,true);assert.equal(result.status,'accepted');
  assert.deepEqual(result.entries,[{position:0,status:'accepted',messageId:'9223372036854775807'},{position:1,status:'accepted',messageId:'9007199254740993'}]);
  assert.equal(parseRahyabResult('send',200,soap('doSendSMS','Send OK.<ReturnIDs>1</ReturnIDs>'),{expectedRecipients:2}).ok,false);
  const partial=parseRahyabResult('send',200,soap('doSendSMS','Send OK.<ReturnIDs>1;-1</ReturnIDs>'),{expectedRecipients:2});
  assert.equal(partial.ok,false);assert.equal(partial.status,'unknown');
  const err=parseRahyabResult('send',200,soap('doSendSMS','Error! Authorization failed. IP not registered: 192.0.2.9 PRIVATE_SECRET 09123456789'));
  assert.deepEqual(err,{ok:false,status:'rejected',code:'AUTHORIZATION'});
  assert.equal(parseRahyabResult('send',200,soap('doSendSMS',"Error! Store failed. Private reason")).status,'unknown');
  assert.equal(parseRahyabResult('send',500,soap('doSendSMS','Send OK.<ReturnIDs>1</ReturnIDs>')).ok,false);
});
test('delivery mapping is precise, unknown IDs never become failed-send retry candidates',()=>{
  const ids=['9223372036854775807','9007199254740993','13','14','15'];
  const r=parseRahyabResult('delivery',200,soap('doGetDelivery','0;2;5;9;-1'),{requestedIds:ids});
  assert.deepEqual((r.entries as Array<{status:string}>).map(x=>x.status),['operator-sent','delivered','undelivered','blocked','unknown']);
  assert.equal(parseRahyabResult('delivery',200,soap('doGetDelivery','2'),{requestedIds:ids}).ok,false);
  const older=parseRahyabResult('delivery-older',200,soap('doGetDeliveryOlder','13:2;15:-1'),{requestedIds:['13','14','15']});
  assert.deepEqual(older.entries,[{messageId:'13',status:'delivered',code:'2'},{messageId:'14',status:'unknown'},{messageId:'15',status:'unknown',code:'-1'}]);
  const check=parseRahyabResult('delivery-by-local-id',200,soap('doCheckClientID','11,9223372036854775807;12,-1'),{requestedIds:['11','12']});
  assert.deepEqual(check.entries,[{localId:'11',status:'accepted',messageId:'9223372036854775807'},{localId:'12',status:'unknown'}]);
});
const infoXml='<UserAllInformation><UserInfo><CreditType>QTY</CreditType><Credit>7866092852.50</Credit><Active>1</Active><ExpireDate>2022-01-1T00:00:00</ExpireDate></UserInfo><PriceInfo><Provider><Name>MCI</Name><UnicodePrice>1.00</UnicodePrice><NonUnicodePrice>2.00</NonUnicodePrice></Provider></PriceInfo><ShortCodes><ShortCode>09123456789</ShortCode></ShortCodes></UserAllInformation>';
const inboxXml='<?xml version="1.0" encoding="UTF-8"?><smsBatch><sms><rowID><![CDATA[9223372036854775807]]></rowID><origAddr><![CDATA[09123456789]]></origAddr><destAddr><![CDATA[10004346]]></destAddr><time><![CDATA[2011/06/13 00:00:14]]></time><message><![CDATA[PRIVATE_OTP < &]]></message></sms></smsBatch>';
test('SOAP XML account and inbox projections preserve precise IDs/credit without raw lines, messages or OTP',()=>{
  assert.equal(parseRahyabResult('hello',200,soap('HelloWorld','Hello World')).ok,true);
  assert.deepEqual(parseRahyabResult('account-info',200,soap('doGetInfo','OK;8546525;2022-02-22;')).entries,{credit:'8546525',expireDate:'2022-02-22'});
  const info=parseRahyabResult('account-info-xml',200,soap('getInfoXML',infoXml));
  assert.equal(info.ok,true);assert.doesNotMatch(JSON.stringify(info),/09123456789/);
  assert.deepEqual(info.entries,{creditType:'QTY',credit:'7866092852.50',active:true,expireDate:'2022-01-01T00:00:00',pricing:[{provider:'MCI',unicodePrice:'1.00',nonUnicodePrice:'2.00'}],shortCodeCount:1});
  const inbox=parseRahyabResult('receive',200,soap('doReceiveSMS',inboxXml),{lastRowId:'10'});
  assert.equal(inbox.ok,true);
  assert.deepEqual(inbox.entries,{count:1,nextRowId:'9223372036854775807',rows:[{rowId:'9223372036854775807',receivedAt:'2011/06/13 00:00:14'}]});
  assert.doesNotMatch(JSON.stringify(inbox),/09123456789|10004346|PRIVATE_OTP/);
  assert.deepEqual(parseRahyabResult('receive',200,soap('doReceiveSMS','<smsBatch/>'),{lastRowId:'25'}).entries,{count:0,nextRowId:'25',rows:[]});
});
test('strict XML parser rejects DTD, entities, namespace spoofing, duplicate results, trailing documents and faults',()=>{
  const good=soap('doGetInfo','OK;1;2022-02-22;');
  const attacks=[
    '<!DOCTYPE soap:Envelope [<!ENTITY x SYSTEM "file:///etc/passwd">]>'+good.replace(/^<\?xml[^?]*\?>/,''),
    good.replace('OK;1;','&external;'),
    good.replace(ns,'https://evil.invalid/'),
    good.replace('</doGetInfoResult>','</doGetInfoResult><doGetInfoResult>OK;2;2022-02-22;</doGetInfoResult>'),
    good+'<extra/>',
    good.replace(/<doGetInfoResponse[\s\S]*<\/doGetInfoResponse>/,'<soap:Fault><faultstring>PRIVATE_SECRET</faultstring></soap:Fault>'),
    good.replace('OK;1;','&#x0;'),
    soap('getInfoXML','<!DOCTYPE UserAllInformation [<!ENTITY a "b">]>'+infoXml),
  ];
  for(const raw of attacks){
    const p=parseRahyabResult('account-info',200,raw);
    assert.equal(p.ok,false);assert.doesNotMatch(JSON.stringify(p),/PRIVATE_SECRET|file:\/\/|external/);
  }
  assert.equal(parseRahyabResult('account-info-xml',200,soap('getInfoXML','<!DOCTYPE UserAllInformation [<!ENTITY a "b">]>'+infoXml)).ok,false);
});
test('REST fixed documented endpoints, POST all credential fields and no raw query',()=>{
  const ip=buildRahyabRestRequest(c,'test_connection',{});
  assert.equal(ip.url,'https://rahyabbulk.ir:8443/ip.ashx');assert.equal(ip.init.method,'GET');assert.equal(ip.init.body,undefined);
  const send=buildRahyabRestRequest(c,'send',{recipient:'09123456789',message:'متن & + / = ?'});
  assert.equal(send.url,'https://rahyabbulk.ir:8443/url/send.ashx');
  assert.equal(send.init.method,'POST');assert.equal(send.init.redirect,'error');
  assert.equal((send.init.headers as Record<string,string>)['Content-Type'],'application/x-www-form-urlencoded;charset=utf-8');
  assert.equal(form(send).get('username'),'synthetic_private_token');assert.equal(form(send).get('password'),'aBcD1');
  assert.equal(form(send).get('message'),'متن & + / = ?');assert.equal(form(send).get('to'),'09123456789');
  assert.equal(new URL(send.url).search,'');
  const status=buildRahyabRestRequest(c,'delivery',{returnIds:['9223372036854775807','9007199254740993']});
  assert.equal(status.url,'https://rahyabbulk.ir:8443/url/delivery.ashx');assert.equal(status.init.method,'POST');
  assert.deepEqual([...form(status).keys()],['username','ReturnIDs']);
  assert.equal(form(status).get('ReturnIDs'),'9223372036854775807;9007199254740993');
  const receive=buildRahyabRestRequest(c,'receive',{lastRowId:'9223372036854775807'});
  assert.equal(receive.url,'https://rahyabbulk.ir:8443/url/receive.ashx');assert.equal(form(receive).get('LastRowID'),'9223372036854775807');
  const info=buildRahyabRestRequest(c,'account-info',{});
  assert.equal(info.url,'https://rahyabbulk.ir:8443/url/GetInfoXML.ashx');assert.equal(info.init.method,'POST');
  assert.throws(()=>buildRahyabRestRequest(c,'send',{recipients:['09123456789','09121234567'],message:'x'}),/RAHYAB_INVALID_INPUT/);
  assert.throws(()=>buildRahyabRestRequest(c,'delivery-older',{returnIds:['1']}),/RAHYAB_OPERATION_UNSUPPORTED/);
});
test('REST parser shares strict response parsing, no PII/secret from IP or XML; legacy positive bare ID supported',()=>{
  const ip=parseRahyabRestResult('ip',200,'192.0.2.4');
  assert.deepEqual(ip,{ok:true,status:'ok',entries:{reachable:true,ipFamily:4}});
  assert.doesNotMatch(JSON.stringify(ip),/192\.0\.2\.4/);
  assert.equal(parseRahyabRestResult('ip',200,'not an IP').ok,false);
  const legacy=parseRahyabRestResult('send',200,'9223372036854775807');
  assert.equal(legacy.messageId,'9223372036854775807');
  assert.equal(legacy.status,'accepted');
  assert.equal(parseRahyabRestResult('send',200,'9223372036854775808').ok,false);
  assert.equal(parseRahyabRestResult('send',200,'Send OK.<ReturnIDs>1;2</ReturnIDs>').ok,false);
  assert.equal(parseRahyabRestResult('send',200,'Send OK.<ReturnIDs>1</ReturnIDs>').status,'accepted');
  assert.equal(parseRahyabRestResult('delivery',200,'2',{requestedIds:['1']}).status,'delivered');
  assert.equal(parseRahyabRestResult('delivery',200,'-1',{requestedIds:['1']}).status,'unknown');
  assert.equal(parseRahyabRestResult('account-info',200,infoXml).ok,true);
  const inbox=parseRahyabRestResult('receive',200,inboxXml);
  assert.equal(inbox.ok,true);assert.doesNotMatch(JSON.stringify(inbox),/PRIVATE_OTP|09123456789/);
  assert.deepEqual(parseRahyabRestResult('receive',200,'',{lastRowId:'50'}).entries,{count:0,nextRowId:'50',rows:[]});
});
