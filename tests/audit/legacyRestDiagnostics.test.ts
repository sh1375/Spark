import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import * as privacy from "../../supabase/functions/send-sms/legacyRestDiagnostics.ts";
import { authorizeSmsMode, matchesSmsModeProvider } from "../../supabase/functions/send-sms/modeAccess.ts";
import { smsQuery } from "../../supabase/functions/_shared/operationQuery.ts";
import { boundedBusinessJson } from "../../supabase/functions/_shared/boundedBusinessJson.ts";
import { parseRahyabRestResult } from "../../supabase/functions/_shared/smsProviders/rahyab.ts";
import { parseSmsIrResult } from "../../supabase/functions/_shared/smsProviders/smsir.ts";
import { isValidPhone, normalizePhone } from "../../supabase/functions/send-sms/phone.ts";

const privateValue="SYNTHETIC_API_KEY_SECRET",phone="09120000000",phone2="09130000000",msg="SENSITIVE_SMS_BODY_123456";
const receipt="9223372036854775807",packId="11111111-2222-3333-4444-555555555555";
const infoXml="<UserAllInformation><UserInfo><CreditType>PREPAID</CreditType><Credit>1234</Credit><Active>1</Active><ExpireDate>2026-12-28</ExpireDate></UserInfo><PriceInfo><Provider><Name>Example</Name><UnicodePrice>10</UnicodePrice><NonUnicodePrice>5</NonUnicodePrice></Provider></PriceInfo><ShortCodes><ShortCode>12345</ShortCode></ShortCodes></UserAllInformation>";
const inboxXml="<smsBatch><sms><rowID>55</rowID><origAddr>"+phone+"</origAddr><destAddr>12345</destAddr><time>2026/12/28 10:11:12</time><message><![CDATA["+msg+"]]></message></sms></smsBatch>";
const source=(p:string)=>readFileSync(new URL("../../supabase/functions/"+p,import.meta.url),"utf8");
const vmCode=(p:string)=>stripTypeScriptTypes(source(p).replace(/^import\s+(?:(?!;)[\s\S])*?;\s*/gm,"").replace(/^export /gm,""));

function actualSms(provider:"rest"|"rahyab_rest", response:(url:string,init:RequestInit)=>Response|Promise<Response>) {
  const calls:Array<{url:string;init:RequestInit}>=[];
  const cfg={id:"provider",api_url:provider==="rest"?"https://api.sms.ir":"https://rahyabbulk.ir:8443",provider_type:provider,api_key:privateValue,token:privateValue,username:privateValue,password:privateValue,line_number:"12345"};
  const q=(table:string)=>{const chain={
    select(){return chain},eq(){return chain},
    async maybeSingle(){return {data:{is_admin:true,is_active:true}}},
    async limit(){assert.equal(table,"sms_providers");return{data:[cfg]}},
  };return chain};
  const handler=vm.runInNewContext(vmCode("send-sms/handler.ts")+"\nhandleSendSms",{
    Request,Response,URL,URLSearchParams,TextEncoder,TextDecoder,AbortSignal,AbortController,Uint8Array,Date,Map,Set,console,crypto,setTimeout,clearTimeout,
    ...privacy,smsQuery,boundedBusinessJson,authorizeSmsMode,matchesSmsModeProvider,parseRahyabRestResult,parseSmsIrResult,isValidPhone,normalizePhone,
    Deno:{env:{get:(k:string)=>k==="SUPABASE_SERVICE_ROLE_KEY"?"server-fixture":"https://synthetic.invalid"}},
    createClient:()=>({auth:{async getUser(){return {data:{user:{id:"admin"}},error:null}}},from:q}),
    requireFullAuthAccess:async()=>({ok:true,userId:"admin",userClient:{}}),deniedResponse:()=>Response.json({}, {status:403}),
    secureEndpoint:()=>true,isSupportedSmsVendorType:()=>true,isNewSmsVendorType:()=>false,reportEdgeFailure:()=> "incident",
    async smsFetch(url:string,init:RequestInit){calls.push({url,init});return response(url,init)},
  });
  const call=async(body:unknown)=>(await handler(new Request("https://spark.invalid/functions/v1/send-sms",{
    method:"POST",headers:{Authorization:"Bearer admin","Content-Type":"application/json"},body:JSON.stringify(body)
  }))).json();
  return {call,calls};
}
const noLeak=(value:unknown)=>assert.doesNotMatch(JSON.stringify(value),new RegExp(privateValue+"|"+phone+"|"+phone2+"|"+msg));
test("bounded response reader checks declared and streamed size",async()=>{
  assert.equal(await privacy.readProviderText(new Response("safe"),8),"safe");
  assert.equal(await privacy.readProviderText(new Response("oversized",{headers:{"content-length":"99"}}),8),null);
  assert.equal(await privacy.readProviderText(new Response("oversized"),8),null);
});
test("actual legacy Rahyab REST test actions preserve IP, credit, inbox, delivery and long receipt; diagnostics contain no raw PII",async()=>{
  const api=actualSms("rahyab_rest",(url)=>{
    if(url.endsWith("/ip.ashx"))return new Response("192.0.2.4");
    if(url.endsWith("/GetInfoXML.ashx"))return new Response(infoXml);
    if(url.endsWith("/receive.ashx"))return new Response(inboxXml);
    if(url.endsWith("/delivery.ashx"))return new Response("2");
    return new Response(receipt);
  });
  const action=(a:string,extra:object={})=>api.call({mode:"rahyab_rest_test",action:a,...extra});
  let result=await action("ip");assert.equal(result.ip,"192.0.2.4");noLeak(result);
  result=await action("get_info");assert.equal(result.accountInfo.credit,"1234");assert.deepEqual(result.accountInfo.shortCodes,["12345"]);noLeak(result);
  result=await action("send",{to:phone,message:msg});assert.deepEqual(result.returnIds,[receipt]);noLeak(result);
  result=await action("delivery",{returnIds:receipt});assert.equal(result.delivery[0].returnId,receipt);assert.equal(result.status,"delivered");noLeak(result);
  result=await action("receive",{lastRowId:"0"});assert.equal(result.messages[0].message,msg);assert.equal(result.messages[0].sender,phone);noLeak(result.debug);assert.equal(result.rawResult,undefined);
  for(const call of api.calls.filter(c=>!c.url.endsWith("/ip.ashx"))){
    assert.equal(call.init.method,"POST");assert.equal(new URL(call.url).search,"");
    assert.ok(String(call.init.body).includes(privateValue));
  }
});
test("Rahyab provider failure and partial send never expose raw response or shifted receipt IDs",async()=>{
  let n=0;const api=actualSms("rahyab_rest",()=>++n===1?new Response(receipt):new Response("Error! Authorization failed: "+privateValue+" "+phone+" "+msg));
  const result=await api.call({mode:"send",mobiles:[phone,phone2],message:msg});
  assert.equal(result.ok,false);assert.equal(result.sent,1);assert.deepEqual(result.returnIds,[receipt,null]);
  noLeak(result);assert.equal(result.response.failures[0].position,1);
});
test("actual SMS.ir credit and send preserve explicit IDs/cost, redact request/response even on partial acceptance",async()=>{
  const api=actualSms("rest",(url)=>url.endsWith("/credit")
    ?Response.json({status:1,data:4321,message:privateValue},{headers:{"x-secret":privateValue}})
    :Response.json({status:1,data:{packId,messageIds:[receipt,null],cost:12.5,message:msg,phone},message:privateValue},{headers:{"x-secret":privateValue}}));
  let result=await api.call({mode:"test_connection"});assert.equal(result.credit,"4321");noLeak(result);
  result=await api.call({mode:"send",mobiles:[phone,phone2],message:msg});assert.equal(result.packId,packId);assert.equal(result.sent,1);
  assert.deepEqual(result.returnIds,[receipt,null]);assert.equal(result.cost,12.5);noLeak(result);
  assert.match(String(api.calls[1].init.body),new RegExp(msg));assert.equal(result.debug[0].requestHeaders["X-API-KEY"],"[redacted]");
});
test("arbitrary provider failures and oversized responses never reflect content",async()=>{
  for(const bad of [()=>new Response(privateValue+" "+phone+" "+msg,{status:503}),()=>new Response(privateValue.repeat(40000)),()=>{throw Error(privateValue+" "+msg)}]){
    const api=actualSms("rest",bad);
    const r=await api.call({mode:"test_connection"});assert.equal(r.ok,false);noLeak(r);
  }
});
test("dispatch log receives only bounded diagnostics and maps accepted receipt by exact recipient index",async()=>{
  const patches:Array<{id:string;value:Record<string,unknown>}>=[];
  let seq=0;
  const db={
    rpc:async(name:string)=>({data:name==="claim_sms_dispatch_v1"?[{log_id:"log"+(++seq),claimed:true}]:[],error:null}),
    from(table:string){
      let patch:Record<string,unknown>|null=null;const q={
        select(){return q},eq(key:string,id:string){if(table==="sms_dispatch_logs"&&patch&&key==="id")patches.push({id,value:patch});return q},
        maybeSingle:async()=>({data:table==="sms_providers"?{id:"provider",title:"Example"}:null}),
        update(value:Record<string,unknown>){patch=value;return q},
        then(resolve:any){return Promise.resolve({error:null}).then(resolve)},
      };return q;
    },
  };
  const fn=vm.runInNewContext(vmCode("send-sms/requestModes.ts")+"\nhandleExternalMode",{
    ...privacy,Response,URL,TextDecoder,Uint8Array,Set,Map,Date,console,
    Deno:{env:{get:()=>privateValue}},isValidPhone,normalizePhone,
    renderSystemSmsTemplate:async()=>({ok:true,text:msg,templateId:"template"}),
    reportEdgeFailure:()=> "incident",
  });
  const response=await fn({supabase:db,caller:{userId:"service",isAdmin:true},json:(value:unknown,status=200)=>Response.json(value,{status}),
    body:{mobiles:[phone,phone2],category:"meeting",eventType:"change",eventKey:"event",context:{sms_policy_deferred_delivery:true}},
    isAuthOtp:false,sendRequest:async()=>Response.json({ok:false,errorCode:"PROVIDER_REJECTED",error:privateValue,response:{raw:msg,phone},returnIds:[null,receipt],status:"partial_success"})});
  const result=await response.json();assert.equal(result.sent,1);noLeak(result);
  const logs=patches.filter(x=>x.value.raw_response);
  assert.equal(logs.length,2);
  assert.equal(logs[0].id,"log1");assert.equal(logs[0].value.status,"failed");
  assert.equal(logs[1].id,"log2");assert.equal(logs[1].value.provider_message_id,receipt);
  noLeak(logs);
});
