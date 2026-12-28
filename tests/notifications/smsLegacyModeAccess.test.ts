import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {authorizeSmsMode,matchesSmsModeProvider} from "../../supabase/functions/send-sms/modeAccess.ts";
const user={userId:"user",isAdmin:false},admin={userId:"admin",isAdmin:true},service={userId:"service",isAdmin:true};
test("ordinary user cannot spend SMS credit directly, run legacy panel tests, pull inbox or clear logs",()=>{
 for(const m of [undefined,"send","test_connection","rahyab_test","rahyab_rest_test","rahyab_rest_delivery_lookup","clear_logs","auth_otp"]){const r=authorizeSmsMode(m,user,false);assert.equal(r.ok,false,String(m));if(!r.ok)assert.equal(r.status,403)}
});
test("unknown mode cannot fall through to provider send, even for admin and service",()=>{for(const actor of [user,admin,service])for(const mode of ["",null,false,1,{},"__proto__","unknown"]){const r=authorizeSmsMode(mode,actor,false);assert.equal(r.ok,false);if(!r.ok)assert.equal(r.status,400)}});
test("existing panel, internal OTP, scheduler and scoped meeting routes remain available to intended callers",()=>{
 for(const m of ["send","test_connection","rahyab_test","rahyab_rest_test","clear_logs"])assert.equal(authorizeSmsMode(m,admin,false).ok,true);
 assert.equal(authorizeSmsMode("auth_otp",service,false).ok,true);assert.equal(authorizeSmsMode("send",service,true).ok,false);assert.equal(authorizeSmsMode("recurring_delivery",service,true).ok,true);
 for(const m of ["dispatch","external","retry_meeting_sms","meeting_delivery_lookup","recurring_delivery"])assert.equal(authorizeSmsMode(m,user,false).ok,true);
 assert.equal(matchesSmsModeProvider("rahyab_test","rest"),false);assert.equal(matchesSmsModeProvider("rahyab_rest_test","rest"),false);assert.equal(matchesSmsModeProvider("rahyab_test","rahyab"),true);assert.equal(matchesSmsModeProvider("rahyab_rest_test","rahyab_rest"),true);
});
test("bound and authorize before routing, queuing or fetching a provider",()=>{const src=readFileSync(new URL("../../supabase/functions/send-sms/handler.ts",import.meta.url),"utf8");const guard=src.indexOf("const modeAccess = authorizeSmsMode");assert.ok(src.indexOf("boundedBusinessJson(req, 256 * 1024)")<guard&&guard>0);for(const needle of ["queueDeferredSms(supabase","if (mode === \"dispatch\")","let q = supabase.from(\"sms_providers\")","runMeetingNotificationBatch(supabase"]){assert.ok(src.indexOf(needle)>guard,needle)}assert.ok(src.indexOf("matchesSmsModeProvider(mode, p.provider_type)")<src.indexOf("if ((p.api_url"));});

import {stripTypeScriptTypes} from "node:module";
import vm from "node:vm";
import {smsQuery} from "../../supabase/functions/_shared/operationQuery.ts";
import {boundedBusinessJson} from "../../supabase/functions/_shared/boundedBusinessJson.ts";
test("actual handler refuses ordinary callers before sensitive provider reads or SMS submission",async()=>{
 const source=readFileSync(new URL("../../supabase/functions/send-sms/handler.ts",import.meta.url),"utf8");
 const code=stripTypeScriptTypes(source.replace(/^import\s+(?:(?!;)[\s\S])*?;\s*/gm,"").replace(/^export /gm,""));
 const access:string[]=[];const denies:string[]=[];
 const q={select(){return q},eq(){return q},async maybeSingle(){return {data:{is_admin:false,is_active:true}}}};
 const handler=vm.runInNewContext(code+"\nhandleSendSms",{
  Request,Response,URL,TextEncoder,AbortSignal,console,crypto,
  Deno:{env:{get(){return ""}}},
  boundedBusinessJson,authorizeSmsMode,matchesSmsModeProvider,smsQuery,
  createClient(){return{auth:{async getUser(){return{data:{user:{id:"ordinary-user"}},error:null}}},from(name:string){access.push(name);assert.equal(name,"profiles");return q}}},
  async requireFullAuthAccess(){return{ok:true,userId:"ordinary-user",userClient:{}}}, deniedResponse(){return Response.json({}, {status:403})},
  async recordAccessDenial(_req:Request,_actor:string,reason:string){denies.push(reason)},
 });
 for(const mode of ["send","rahyab_test","rahyab_rest_test","test_connection","clear_logs","invalid"]) {
  const request=new Request("https://example.test/functions/v1/send-sms",{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer synthetic"},body:JSON.stringify({mode})});
  const response=await handler(request);assert.equal(response.status,mode==="invalid"?400:403);
 }
 assert.equal(denies.length,5);assert.ok(access.every(x=>x==="profiles"));
});
