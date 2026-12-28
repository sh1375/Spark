import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { boundedBusinessJson } from "../../supabase/functions/_shared/boundedBusinessJson.ts";

const secret = "PRIVATE_AUTH_RESPONSE_SENTINEL";
const target = "12345678-1234-1234-1234-123456789abc";
const incident = "synthetic-incident";
function loadHandler(slug:string, mocks:Record<string,unknown>) {
  const src = readFileSync(new URL("../../supabase/functions/"+slug+"/index.ts", import.meta.url),"utf8");
  const code = stripTypeScriptTypes(src.replace(/^import\s+(?:(?!;)[\s\S])*?;\s*/gm,""));
  let handler:any;
  const env = { get(k:string) { return k.endsWith("URL") ? "https://internal.example.test" : "synthetic"; } };
  vm.runInNewContext(code, {
    Request, Response, AbortSignal, URL, crypto, console, setTimeout, clearTimeout,
    Deno:{env,serve(fn:any){handler=fn;}},
    withCors:(fn:any)=>fn, reportEdgeFailure:()=>incident,
    boundedBusinessJson, ...mocks
  });
  return handler;
}
test("scheduler never forwards target body and refuses redirects with credentials",async()=>{
  for (const status of [200,500]) {
    const handler = loadHandler("scheduler-dispatch", {
      createClient:()=>({rpc:async()=>({data:true})}),
      fetch:async(_url:string,opts:RequestInit)=>{
        assert.equal(opts.redirect,"error"); assert.equal(opts.cache,"no-store");
        return new Response(secret,{status});
      }
    });
    const response=await handler(new Request("https://example.test/functions/v1/scheduler-dispatch",{method:"POST",headers:{"X-Cron-Secret":"synthetic","Content-Type":"application/json"},body:JSON.stringify({task:"daily_report"})}));
    assert.equal(response.status,status===500?502:200);
    const body=await response.json(); assert.equal(body.target_status,status); assert.equal(JSON.stringify(body).includes(secret),false);
  }
});
test("phone sync avoids retry after ambiguous response; verifies actual confirmed phone",async()=>{
  for(const confirmed of [false,true]){
    let updates=0, reads=0;
    const profile={select(){return profile},eq(){return profile},async maybeSingle(){return {data:{is_active:true,is_admin:true,phone:"989120000000"}}}};
    const handler=loadHandler("sync-profile-phone-to-auth", {
      normalizeIranPhone:(x:string|null)=>String(x||"").replace(/^\+/,""),
      requireFullAuthAccess:async()=>({ok:true,userId:target}), deniedResponse:()=>Response.json({}, {status:403}),
      createClient:()=>({
        from:(table:string)=>table==="audit_log"?{insert:async()=>({})}:profile,
        rpc:async()=>({data:[{status:"PROFILE_ONLY"}]}),
        auth:{admin:{getUserById:async()=>({data:{user:++reads===1?{phone:null}:{phone:confirmed?"989120000000":null,phone_confirmed_at:confirmed?"2026-01-01":null}}})}}
      }),
      fetch:async(_url:string,opts:RequestInit)=>{updates++;assert.equal(opts.redirect,"error");throw new Error(secret)}
    });
    const response=await handler(new Request("https://example.test/functions/v1/sync-profile-phone-to-auth",{method:"POST",body:JSON.stringify({user_id:target,action:"sync"})}));
    assert.equal(updates,1);assert.equal(reads,2);assert.equal(response.status,confirmed?200:500);
    assert.equal(JSON.stringify(await response.json()).includes(secret),false);
  }
});
