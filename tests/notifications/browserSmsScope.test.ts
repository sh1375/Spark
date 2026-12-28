import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { authorizeBrowserSms } from "../../supabase/functions/send-sms/browserScope.ts";
import { authorizeSmsMode, matchesSmsModeProvider } from "../../supabase/functions/send-sms/modeAccess.ts";
import { smsQuery } from "../../supabase/functions/_shared/operationQuery.ts";
import { boundedBusinessJson } from "../../supabase/functions/_shared/boundedBusinessJson.ts";
const actor="11111111-1111-4111-8111-111111111111",target="22222222-2222-4222-8222-222222222222",mid="33333333-3333-4333-8333-333333333333";
const phone="09120000000";
const internal={category:"meeting",eventType:"invite",meetingId:mid,targetUserId:target};
const external={category:"meeting",eventType:"invite",meetingId:mid,mobiles:[phone]};
function fixture(opts:{foreign?:boolean; hidden?:boolean; visible?:boolean; owner?:boolean; contact?:boolean}={}) {
 const reads:string[]=[];
 const directory={from(table:string){assert.equal(table,"profiles");reads.push("directory");return {select(){return this},async in(){return {data:[{user_id:actor,is_active:true,organization:"Org"},{user_id:target,is_active:true,is_hidden:opts.hidden===true,organization:opts.foreign?"Other":"Org"}]}}}}};
 const user={from(table:string){reads.push(table);return {select(){return this},eq(){return this},order(){return this},async maybeSingle(){return {data:opts.visible===false?null:{id:mid,user_id:opts.owner===false?target:actor,external_participants:["Guest"],external_informees:["Other"]}}},async range(){return {data:opts.contact===false?[]:[{name:"Guest",phone}]}}}}};
 return {directory,user,reads};
}
test("internal recipient scope is same organization and active, meeting lookup is JWT-scoped",async()=>{
 for(const opt of [{foreign:true},{hidden:true},{visible:false}]){const f=fixture(opt);const r=await authorizeBrowserSms("dispatch",internal,actor,f.directory,f.user);assert.equal(r.ok,false);if(opt.visible===false)assert.deepEqual(f.reads,["meetings"]);}
 const f=fixture();assert.equal((await authorizeBrowserSms("dispatch",internal,actor,f.directory,f.user)).ok,true);
});
test("external recipient must be related owner contact, not arbitrary mobile or reader",async()=>{
 for(const opt of [{owner:false},{contact:false},{visible:false}]){const f=fixture(opt);assert.equal((await authorizeBrowserSms("external",external,actor,f.directory,f.user)).ok,false);}
 const f=fixture();for(const payload of [{...external,mobiles:["09120000001"]},{...external,eventType:"informee_invite"},{...external,meetingId:null},{...external,category:"system"},{...external,mobiles:[23]}])assert.equal((await authorizeBrowserSms("external",payload,actor,f.directory,f.user)).ok,false);
 assert.equal((await authorizeBrowserSms("external",external,actor,f.directory,f.user)).ok,true);
 assert.equal((await authorizeBrowserSms("external",{...external,eventType:"cancel"},actor,f.directory,f.user)).ok,true);
});
test("actual handler denies foreign or inaccessible dispatch before rendering or provider access",async()=>{
 const source=readFileSync(new URL("../../supabase/functions/send-sms/handler.ts",import.meta.url),"utf8");
 const code=stripTypeScriptTypes(source.replace(/^import\s+(?:(?!;)[\s\S])*?;\s*/gm,"").replace(/^export /gm,""));
 const f=fixture({visible:false});let dispatched=0,denied=0;
 const handler=vm.runInNewContext(code+"\nhandleSendSms",{
  Request,Response,URL,TextEncoder,AbortSignal,console,crypto,Deno:{env:{get(){return ""}}},
  boundedBusinessJson,authorizeSmsMode,matchesSmsModeProvider,smsQuery,authorizeBrowserSms,
  createClient(){return{auth:{async getUser(){return{data:{user:{id:actor}},error:null}}},from(table:string){assert.equal(table,"profiles");const q={select(){return q},eq(){return q},async maybeSingle(){return {data:{is_admin:false,is_active:true}}}};return q}}},
  async requireFullAuthAccess(){return{ok:true,userId:actor,userClient:f.user}},deniedResponse(){return Response.json({}, {status:403})},
  async recordAccessDenial(_r:Request,_a:string,c:string){assert.equal(c,"SMS_OBJECT_DENIED");denied++},
  async handleDispatchMode(){dispatched++;throw Error("unexpected dispatch")},
  async handleExternalMode(){dispatched++;throw Error("unexpected external")},
 });
 for(const body of [{...internal,mode:"dispatch"},{...external,mode:"external"}]){
 const r=await handler(new Request("https://example.test/functions/v1/send-sms",{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer synthetic"},body:JSON.stringify(body)}));assert.equal(r.status,403);
 }
 assert.equal(dispatched,0);assert.equal(denied,2);
});

test("accepted or declined response must match persisted actor invitation and actual organizer/delegator",async()=>{
 const realTarget=target;
 for(const [status,event,ok] of [["accepted","meeting_confirmed",true],["declined","meeting_declined",true],["pending","meeting_confirmed",false],["accepted","meeting_declined",false]] as const){
  const read:string[]=[];
  const directory={from(table:string){read.push(table);return { select(){return this},eq(){return this},
    async maybeSingle(){return {data:table==="meeting_inbox"?{status,delegated_by_user_id:null}:{id:mid,user_id:realTarget}}},
    async in(){return {data:[{user_id:actor,is_active:true,organization:"Org"},{user_id:realTarget,is_active:true,organization:"Org"}]}}
  }}};
  const user={from(){throw Error("declined invitation may no longer be visible")}};
  const r=await authorizeBrowserSms("dispatch",{...internal,eventType:event},actor,directory,user);
  assert.equal(r.ok,ok);
  if(!ok)assert.deepEqual(read,["meeting_inbox"]);
  const wrong=await authorizeBrowserSms("dispatch",{...internal,eventType:event,targetUserId:mid},actor,directory,user);
  assert.equal(wrong.ok,false);
 }
});
