import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFarazRequest, parseFarazResult } from '../../supabase/functions/_shared/smsProviders/faraz.ts';

const cfg={api_key:"synthetic-faraz-key",line_number:"90008361",username:"synthetic-user",password:"synthetic-password",token:"synthetic-token"};
const reqKey="4f86668b-1e3e-446b-89fd-c83ec4683dd8";
const sample={recipient:"09120000000",text:"synthetic test",idempotency_key:reqKey};
const parseBody=(init:RequestInit)=>JSON.parse(String(init.body));
const success=(data:unknown)=>({status:"success",message:"raw synthetic secret",data});

test("profile and balance are fixed safe GETs with API-key header and no credential in URL",()=>{
  for(const [operation,path] of [["profile","account/profile"],["balance","account/balance"]]){
    const r=buildFarazRequest(cfg,operation,{});
    assert.equal(r.url,"https://api.iranpayamak.com/ws/v1/"+path);
    assert.equal(r.init.method,"GET");assert.equal(r.init.body,undefined);
    assert.equal(new Headers(r.init.headers).get("Api-Key"),cfg.api_key);
    assert.equal(new Headers(r.init.headers).has("Authorization"),false);
    assert.equal(r.init.redirect,"error");
    assert.ok(!r.url.includes(cfg.api_key));
  }
  for(const op of ["orders/pay","wallet/charge","http://example.test","constructor","__proto__","auth/login"]){
    assert.throws(()=>buildFarazRequest(cfg,op,{}),/FARAZ_OPERATION_UNSUPPORTED/);
  }
  assert.throws(()=>buildFarazRequest({token:"synthetic"},"balance",{}),/FARAZ_CREDENTIAL_REQUIRED/);
  assert.throws(()=>buildFarazRequest({api_key:"key\r\nHost: fake"},"balance",{}),/FARAZ_CREDENTIAL_REQUIRED/);
});
test("simple SMS uses direct normalized recipients and explicit idempotency, not phonebooks",()=>{
  const r=buildFarazRequest(cfg,"simple",{...sample,recipient:"+989120000000"});
  assert.equal(r.url,"https://api.iranpayamak.com/ws/v1/sms/simple");
  assert.equal(r.init.method,"POST");
  assert.equal(new Headers(r.init.headers).get("Idempotency-Key"),reqKey);
  assert.deepEqual(parseBody(r.init),{text:sample.text,recipients:["09120000000"],line_number:cfg.line_number,number_format:"english"});
  const m=buildFarazRequest(cfg,"simple",{text:"test",recipients:["۰۹۱۲۰۰۰۰۰۰۰","09130000000"],line_number:"1234",number_format:"persian",schedule:"2099-12-01 10:30:00",idempotency_key:reqKey});
  assert.deepEqual(parseBody(m.init),{text:"test",recipients:["09120000000","09130000000"],line_number:"1234",number_format:"persian",schedule:"2099-12-01 10:30:00"});
  for(const invalid of [{...sample,idempotency_key:"short"},{...sample,idempotency_key:undefined},{...sample,recipient:"0912-0000000"},{...sample,recipients:["09120000000"]},{...sample,selectedPhoneBooks:[{id:1}]},{...sample,line_number:"https://x.test"},{...sample,text:""},{...sample,schedule:"2000-01-01 00:00:00"},{...sample,schedule:"2099-02-31 00:00:00"},{...sample,number_format:"other"}]){
    assert.throws(()=>buildFarazRequest(cfg,"simple",invalid),/FARAZ_INVALID_INPUT/);
  }
  assert.throws(()=>buildFarazRequest(cfg,"simple",{text:"test",recipients:["09120000000","+989120000000"],idempotency_key:reqKey}),/FARAZ_INVALID_INPUT/);
  assert.throws(()=>buildFarazRequest(cfg,"simple",{text:"test",recipients:Array(101).fill("09120000000"),idempotency_key:reqKey}),/FARAZ_INVALID_INPUT/);
});
test("pattern sends the explicitly documented attribute mapping example, rejects ambiguity or injection",()=>{
  const input={recipient:"09120000000",code:"fixture",attributes:{code:"12345"},idempotency_key:reqKey};
  const r=buildFarazRequest(cfg,"pattern",input);
  assert.equal(r.url,"https://api.iranpayamak.com/ws/v1/sms/pattern");
  assert.deepEqual(parseBody(r.init),{code:"fixture",recipient:"09120000000",attributes:{code:"12345"},line_number:cfg.line_number,number_format:"english"});
  for(const changes of [{attributes:[{code:"12345"}]},{attributes:{code:12345}},{attributes:JSON.parse('{"__proto__":"bad"}')},{attributes:{constructor:"bad"}},{attributes:{'a/b':"bad"}},{attributes:undefined},{schedule:"2099-01-01 00:00:00"},{code:"../bad"}]){
    assert.throws(()=>buildFarazRequest(cfg,"pattern",{...input,...changes}),/FARAZ_INVALID_INPUT/);
  }
});
test("peer-to-peer limits peers and numbers, supports distinct message texts without phonebook targeting",()=>{
  const p={peers:[{text:"first",recipient:"09120000000"},{text:"second",recipients:["09130000000"]}],idempotency_key:reqKey};
  const r=buildFarazRequest(cfg,"peerToPeer",p);
  assert.equal(r.url,"https://api.iranpayamak.com/ws/v1/sms/peer-to-peer");
  assert.deepEqual(parseBody(r.init).peers,[{text:"first",recipients:["09120000000"]},{text:"second",recipients:["09130000000"]}]);
  assert.throws(()=>buildFarazRequest(cfg,"peerToPeer",{peers:Array(21).fill(p.peers[0]),idempotency_key:reqKey}),/FARAZ_INVALID_INPUT/);
  assert.throws(()=>buildFarazRequest(cfg,"peerToPeer",{peers:[{text:"hello",selectedPhoneBooks:[{id:1}]}],idempotency_key:reqKey}),/FARAZ_INVALID_INPUT/);
});
test("delivery IDs stay exact decimal strings; path, page and status cannot inject",()=>{
  const huge="18446744073709551615";
  const detail=buildFarazRequest(cfg,"delivery",{message_id:huge});
  assert.equal(detail.url,"https://api.iranpayamak.com/ws/v1/send_request/"+huge);
  assert.equal(buildFarazRequest(cfg,"delivery",{id:12}).url,"https://api.iranpayamak.com/ws/v1/send_request/12");
  assert.equal(buildFarazRequest(cfg,"deliveryItems",{id:huge,page:2,limit:10,status:"delivered"}).url,"https://api.iranpayamak.com/ws/v1/send_request/"+huge+"/items?page=2&limit=10&status=delivered");
  for(const id of [Number.MAX_SAFE_INTEGER+1,"1/../payment","1?token=secret",0,-1])assert.throws(()=>buildFarazRequest(cfg,"delivery",{id}),/FARAZ_INVALID_INPUT/);
  assert.throws(()=>buildFarazRequest(cfg,"deliveryList",{limit:101}),/FARAZ_INVALID_INPUT/);
  assert.throws(()=>buildFarazRequest(cfg,"deliveryList",{status:"delivered"}),/FARAZ_INVALID_INPUT/);
  assert.throws(()=>buildFarazRequest(cfg,"patternDetail",{code:".."}),/FARAZ_INVALID_INPUT/);
});
test("send result distinguishes acceptance from delivery, partial failures and unsafe IDs",()=>{
  const s=parseFarazResult("simple",200,success({id:"18446744073709551615",status:"sent",text:"private",recipient:"09120000000"}));
  assert.equal(s.ok,true);assert.equal(s.status,"accepted");assert.equal(s.messageId,"18446744073709551615");
  assert.equal(JSON.stringify(s).includes("private"),false);assert.equal(JSON.stringify(s).includes("09120000000"),false);
  assert.equal(parseFarazResult("simple",200,success({id:Number.MAX_SAFE_INTEGER+1,status:"sent"})).status,"uncertain");
  assert.equal(parseFarazResult("simple",200,success({id:42,status:"delivered"})).status,"uncertain");
  assert.equal(parseFarazResult("simple",200,success({id:42,status:"insufficient-balance"})).code,"INSUFFICIENT_BALANCE");
  const w=parseFarazResult("pattern",200,{...success({id:42,status:"in-queue"}),warnings:[{code:"service_pattern_on_non_service_line",message:"secret"}]});
  assert.equal(w.ok,true);assert.ok(JSON.stringify(w).includes("SERVICE_PATTERN_ON_NON_SERVICE_LINE"));assert.ok(!JSON.stringify(w).includes("secret"));
  const p=parseFarazResult("peerToPeer",200,success([{id:1,status:"init"},"raw PII"]));
  assert.equal(p.ok,false);assert.equal(p.status,"partial");assert.ok(!JSON.stringify(p).includes("raw PII"));
  assert.deepEqual(parseFarazResult("simple",409,{status:"error",message:"sensitive",data:{reason:"duplicate_in_progress"}}),{ok:false,status:"uncertain",code:"DUPLICATE_IN_PROGRESS"});
  assert.equal(parseFarazResult("simple",503,{}).status,"uncertain");
  assert.equal(parseFarazResult("simple",0,null).status,"uncertain");
});
test("report status is per item and raw content/phone/metadata are never reflected",()=>{
  const list=parseFarazResult("deliveryList",200,success({current_page:1,per_page:20,data:[{id:"12",status:"sent",type:"simple",sent_text:"private"}]}));
  assert.equal(list.ok,true);assert.ok(!JSON.stringify(list).includes("private"));
  const items=parseFarazResult("deliveryItems",200,success({current_page:1,per_page:20,data:[{id:"10",request_id:"12",status:"delivered",destination:"09121234567",text:"private",error_reason:"secret"},{id:11,request_id:12,status:"sent"}]}));
  assert.equal(items.ok,true);
  const entries=(items.entries as {data:Array<Record<string,unknown>>}).data;
  assert.equal(entries[0].delivered,true);assert.equal(entries[0].destination_masked,"*******4567");assert.equal(entries[1].delivered,false);
  assert.ok(!JSON.stringify(items).includes("09121234567"));assert.ok(!JSON.stringify(items).includes("private"));assert.ok(!JSON.stringify(items).includes("secret"));
  const detail=parseFarazResult("delivery",200,success({sendRequest:{id:"12",status:"in-queue",sent_text:"private",line:{id:123}}}));
  assert.equal(detail.messageId,"12");assert.equal(detail.status,"in-queue");assert.ok(!JSON.stringify(detail).includes("private"));
});
test("account, balance and pattern projection expose only validated, necessary fields",()=>{
  const p=parseFarazResult("profile",200,success({verified:true,blocked:false,displayName:"private",mobile:"09120000000",permissions:"sensitive",plan:{id:5,expiryDate:"2099-01-01T10:30:00Z"}}));
  assert.deepEqual(p.entries,{verified:true,blocked:false,plan_id:"5",plan_expiry:"2099-01-01T10:30:00Z"});
  const b=parseFarazResult("balance",200,success({balanceAmount:5000,balanceCount:25,details:[{count:25,rate:200,amount:5000,secret:"private"}]}));
  assert.deepEqual(b.entries,{balanceAmount:5000,balanceCount:25,details:[{count:25,rate:200,amount:5000}]});
  const patterns=parseFarazResult("patterns",200,success({current_page:1,per_page:20,data:[{id:42,code:"fixture",status:"active",text:"private",category:1,is_advertising:false,admin_message:"private",attributes:[{var:"code",type:"int",length:6,value:"private"}]}]}));
  assert.equal(patterns.ok,true);assert.ok(!JSON.stringify(patterns).includes("private"));
  assert.deepEqual((patterns.entries as {data:unknown[]}).data,[{id:"42",code:"fixture",status:"active",category:1,is_advertising:false,attributes:[{var:"code",type:"int",length:6}]}]);
});
test("voice OTP permits local explicit codes only, returns no code or clear recipient, and never claims verification",()=>{
  const r=buildFarazRequest({token:"synthetic-session"},"voiceOtp",{recipient:"09120000000",code:"12345",idempotency_key:reqKey});
  assert.equal(new Headers(r.init.headers).get("Authorization"),"Bearer synthetic-session");
  assert.equal(r.url,"https://api.iranpayamak.com/ws/v1/voice-otp/send");
  assert.deepEqual(parseBody(r.init),{recipient:"09120000000",code:"12345"});
  for(const code of [undefined,"01234","123","123456789",12345])assert.throws(()=>buildFarazRequest(cfg,"voiceOtp",{recipient:"09120000000",code,idempotency_key:reqKey}),/FARAZ_INVALID_INPUT/);
  const result=parseFarazResult("voiceOtp",200,success({id:9,status:"pending",code:"98765432",recipient:"09120000000",code_length:5,price_toman:300}));
  assert.equal(result.status,"accepted");assert.ok(!JSON.stringify(result).includes("98765432"));assert.ok(!JSON.stringify(result).includes("09120000000"));
  const status=parseFarazResult("voiceOtpStatus",200,success({id:9,status:"sent",call_result:"answered",recipient:"09120000000",code:"98765432",refunded:false}));
  assert.equal(status.status,"sent");assert.ok(!JSON.stringify(status).includes("verified"));assert.ok(!JSON.stringify(status).includes("98765432"));assert.ok(!JSON.stringify(status).includes("09120000000"));
});
