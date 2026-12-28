import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { dailySmsDiagnostic, dailyProviderId, dailyProviderCost } from "../../supabase/functions/send-daily-meetings/dailyReportPrivacy.ts";
import { legacyRahyabError, legacySoapDiagnosticFields, legacySoapDiagnosticUrl, publicLegacyAccountXml } from "../../supabase/functions/rahyab-sms/legacyDiagnostics.ts";
import { reportEdgeFailure } from "../../supabase/functions/_shared/edgeFailure.ts";
const secret="SYNTHETIC_PRIVATE_TOKEN";
const phone="09120000000";
const msg="SYNTHETIC_MESSAGE_OTP_123456";
const esc=(x:string)=>x.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
const soap=(method:string,result:string)=>'<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><'+method+'Response xmlns="http://tempuri.org/"><'+method+'Result>'+esc(result)+'</'+method+'Result></'+method+'Response></soap:Body></soap:Envelope>';
const infoXml="<UserAllInformation><UserInfo><CreditType>PREPAID</CreditType><Credit>1234</Credit><Active>1</Active><ExpireDate>2026-12-28</ExpireDate></UserInfo><PriceInfo><Provider><Name>Example</Name><UnicodePrice>10</UnicodePrice><NonUnicodePrice>5</NonUnicodePrice></Provider></PriceInfo><ShortCodes><ShortCode>12345</ShortCode></ShortCodes></UserAllInformation>";
const edgePath=(path:string)=>new URL("../../supabase/functions/"+path,import.meta.url);
const read=(path:string)=>readFileSync(edgePath(path),"utf8");
const vmCode=(path:string)=>stripTypeScriptTypes(read(path).replace(/^import\s+(?:(?!;)[\s\S])*?;\s*/gm,"").replace(/^export \{[^}]+\};\s*$/gm,"").replace(/^export /gm,""));

test("daily reports project only safe status fields, not unknown error text, recipient data or upstream response",()=>{
  const input={ok:false,errorCode:secret,error:msg,phone,response:{key:secret},debug:[phone],status:secret};
  assert.deepEqual(dailySmsDiagnostic(input),{ok:false,errorCode:"SMS_DISPATCH_FAILED",status:null});
  assert.deepEqual(dailySmsDiagnostic({ok:true,reason:"DEFERRED_BY_SMS_POLICY"}),{ok:true,errorCode:"DEFERRED_BY_SMS_POLICY",status:null});
  assert.equal(dailyProviderId("9223372036854775807"),"9223372036854775807");
  assert.equal(dailyProviderId("invalid "+secret),null);
  assert.equal(dailyProviderCost("12.34"),12.34);
  assert.equal(dailyProviderCost(secret),null);
  const source=read("send-daily-meetings/index.ts");
  assert.doesNotMatch(source,/raw_response:\s*smsData|(?:error_text|error):\s*(?:insertErr|meetingsErr|inboxErr|err)\.message|smsError\s*=\s*(?:e\.message|smsData\?\.error)/);
  assert.match(source,/raw_response:\s*diagnostic/);
  const log=source.slice(source.indexOf("console.info(JSON.stringify"),source.indexOf("// ── Dry run:"));
  assert.doesNotMatch(log,/user_id|meeting_ids|recipientReports|phone/);
});
test("registration RPC failures cannot log raw responses, exception text or credential-bearing URL",async()=>{
  for(const mode of ["http","network"]){
    const events:unknown[][]=[];
    let captured:RequestInit|undefined;
    const fn=vm.runInNewContext(vmCode("_shared/registration-security.ts")+"\ngetAllowedOrigins",{
      Set,Date,AbortSignal,Response,console:{log:(...x:unknown[])=>events.push(x),error:(...x:unknown[])=>events.push(x)},
      Deno:{env:{get:(k:string)=>k==="SUPABASE_URL"?"https://synthetic.invalid":secret}},
      async fetch(_url:string,init:RequestInit){captured=init;if(mode==="network")throw new Error(secret);return new Response(secret,{status:503});},
      reportEdgeFailure:(...args:unknown[])=>events.push(args),
    });
    assert.equal((await fn()).size,0);
    assert.ok(events.length);assert.equal(JSON.stringify(events).includes(secret),false);
    assert.equal(captured?.redirect,"error");assert.equal(captured?.cache,"no-store");
  }
});
test("legacy SOAP diagnostics preserve structure but never credentials, message or phone",()=>{
  const fields=legacySoapDiagnosticFields({uUsername:secret,uPassword:secret,uCellphones:phone,uMessage:msg,uFarsi:"true",other:secret});
  assert.deepEqual(fields,{uUsername:"[redacted]",uPassword:"[redacted]",uCellphones:"[redacted]",uMessage:"[redacted]",uFarsi:"true"});
  assert.equal(legacySoapDiagnosticUrl("https://rahyabbulk.ir:8443/WebService/SMS.asmx?token="+secret),"https://rahyabbulk.ir:8443/WebService/SMS.asmx");
  assert.equal(legacySoapDiagnosticUrl("https://rahyabbulk.ir:8443/"+secret),"https://rahyabbulk.ir:8443/[configured endpoint]");
  for(const value of ["Error! Authorization failed: "+secret+" "+phone,secret,msg]) assert.doesNotMatch(legacyRahyabError(value)!,new RegExp(secret+"|"+phone+"|"+msg));
  const result=publicLegacyAccountXml(soap("getInfoXML",infoXml),200)!;
  assert.equal(result.credit,"1234"); assert.match(result.rawXml,/<Credit>1234<\/Credit>/);
  assert.doesNotMatch(result.rawXml,/<ShortCode>12345<\/ShortCode>/);
  assert.equal(publicLegacyAccountXml(soap("getInfoXML",infoXml.replace("</UserInfo>","<Password>"+secret+"</Password></UserInfo>")),200),null);
});
test("actual legacy SOAP handler keeps successful UI result and debug metadata, rejects raw provider errors",async()=>{
  let sendBody="";
  let result=new Response(soap("doSendSMS","Send OK.<ReturnIDs>123456789</ReturnIDs>"));
  let fail=false;
  const fn=vm.runInNewContext(vmCode("rahyab-sms/handler.ts")+"\nhandleRahyab",{
    Request,Response,URL,TextEncoder,TextDecoder,Uint8Array,AbortController,AbortSignal,Date,Set,Object,RegExp,console,
    setTimeout,clearTimeout,legacyRahyabError,legacySoapDiagnosticFields,legacySoapDiagnosticUrl,publicLegacyAccountXml,
    reportEdgeFailure:()=> "incident",
    Deno:{env:{get:(k:string)=>k==="SUPABASE_SERVICE_ROLE_KEY"?secret:"https://synthetic.invalid"}},
    createClient:()=>({}),secureEndpoint:()=>true,
    async smsFetch(_url:string,init:RequestInit){sendBody=String(init.body);if(fail)throw Error(secret+" "+msg);return result;},
  });
  const call=(action:string,extra:object={})=>fn(new Request("https://spark.invalid/functions/v1/rahyab-sms",{
    method:"POST",headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json"},
    body:JSON.stringify({action,debug:true,_providerOverride:{soap_url:"https://rahyabbulk.ir:8443/WebService/SMS.asmx",token:secret,password:secret,short_code:"12345"},...extra}),
  }));
  let response=await call("send",{mobiles:[phone],message:msg});
  let data=await response.json();assert.equal(data.ok,true);
  assert.deepEqual(data.returnIds,["123456789"]);
  assert.ok(sendBody.includes(secret)&&sendBody.includes(phone)&&sendBody.includes(msg));
  assert.doesNotMatch(JSON.stringify(data),new RegExp(secret+"|"+phone+"|"+msg));
  assert.equal(data.debug[0].soapAction,"doSendSMS");
  assert.equal(data.debug[0].responseStatus,200);
  result=new Response(soap("doGetInfo","Error! Authorization failed: "+secret+" "+phone));
  data=await (await call("test")).json();assert.equal(data.ok,false);assert.doesNotMatch(JSON.stringify(data),new RegExp(secret+"|"+phone));
  fail=true;
  data=await (await call("test")).json();assert.equal(data.ok,false);assert.doesNotMatch(JSON.stringify(data),new RegExp(secret+"|"+msg));
});
test("Bale OTP operational log omits recipient identity, event reference and OTP",async()=>{
  const lines:string[]=[];
  const fn=vm.runInNewContext(vmCode("_shared/send-bale-auth-code.ts")+"\nsendBaleAuthCode",{
    Set,Date,console:{info:(x:string)=>lines.push(x)},
  });
  const q={select(){return q},eq(){return q},maybeSingle:async()=>({data:null,error:{message:secret}})};
  const result=await fn({supabase:{from:()=>q},userId:phone,eventRef:secret,otp:msg,purpose:"phone_login"});
  assert.equal(result.status,"skipped");
  assert.equal(lines.length,1);const event=JSON.parse(lines[0]);
  assert.equal(event.event,"GLOBAL_CONFIG_UNAVAILABLE");assert.equal(event.purpose,"phone_login");
  assert.doesNotMatch(lines[0],new RegExp(secret+"|"+phone+"|"+msg));
});
