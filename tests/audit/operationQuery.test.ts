import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import vm from "node:vm";
import { chatAttachmentQuery, taskAttachmentQuery, safirQuery, smsQuery } from "../../supabase/functions/_shared/operationQuery.ts";

const base="https://spark.example.invalid/functions/v1/test";
const id="11111111-1111-4111-8111-111111111111";
const upload="conversation="+id+"&request="+id+"&ext=zip&size=1000";
const url=(query:string)=>base+"?"+query;

test("existing chat upload, destination checks, controls and archive upload query shapes remain valid",()=>{
  for(const query of [upload, upload+"&locked=1", upload.replace("conversation","channel"),
    "effective=1&conversation="+id, "effective=1&channel="+id, "policy=1", "download=1", "cancel=1"]){
    assert.ok(chatAttachmentQuery(url(query)),query);
  }
  for(const query of [upload+"&size=1",upload+"&%73ize=1",upload+"&channel="+id,
    upload+"&policy=1","policy=1&download=1","effective=1&cancel=1",
    "policy=0","effective=1&conversation="+id+"&channel="+id,
    "download=1&path=other","cancel=1&cancel=1","policy=1&__proto__=x",upload+"&locked=false"]){
    assert.equal(chatAttachmentQuery(url(query)),null,query);
  }
});
test("task, Safir and SMS query selection accepts the emitted client paths, rejects ambiguity",()=>{
  assert.ok(taskAttachmentQuery(url("task="+id+"&size=1000")));
  for(const q of ["task="+id+"&task="+id,"task="+id+"&size=1&size=2","task="+id+"&action=delete"])
    assert.equal(taskAttachmentQuery(url(q)),null,q);
  assert.ok(safirQuery(base));
  assert.ok(safirQuery(url("upload=1&confirm=1&revision=2&size=3&ext=png&request_id="+id)));
  for(const q of ["upload=0","upload=1&upload=0","confirm=1","upload=1&confirm=1&confirm=0","upload=1&action=send","upload=1&request_id="+id+"&%72equest_id="+id])
    assert.equal(safirQuery(url(q)),null,q);
  assert.ok(smsQuery(base));assert.ok(smsQuery(url("provider_test=1")));
  for(const q of ["provider_test=0","provider_test=1&provider_test=0","provider_test=0&%70rovider_test=1","mode=send","provider_test=1&mode=send"])
    assert.equal(smsQuery(url(q)),null,q);
});
test("actual handlers reject conflicting routing metadata before body consumption and service work",async()=>{
  for(const item of [
    {path:"chat-attachment-upload/index.ts",query:"policy=1&download=1"},
    {path:"task-attachment-upload/index.ts",query:"task="+id+"&size=1&size=2"},
    {path:"bale-safir-admin/index.ts",query:"upload=1&upload=0"},
    {path:"send-sms/handler.ts",query:"provider_test=1&provider_test=0"},
  ]){
    const source=readFileSync(new URL("../../supabase/functions/"+item.path,import.meta.url),"utf8");
    const code=stripTypeScriptTypes(source.replace(/^import\s+(?:(?!;)[\s\S])*?;\s*/gm,"").replace(/^export /gm,""));
    let handler:((r:Request)=>Promise<Response>)|undefined,serviceCalls=0;
    const context={
      Request,Response,URL,TextEncoder,AbortSignal,console,crypto,performance,
      Deno:{serve(fn:(r:Request)=>Promise<Response>){handler=fn},env:{get(){serviceCalls++;throw Error("unexpected env access")}}},
      withCors:(fn:unknown)=>fn,
      chatAttachmentQuery,taskAttachmentQuery,safirQuery,smsQuery,
      requireFullAuthAccess:async()=>({ok:true,userId:id,userClient:{rpc:async()=>({data:true})}}),
      createClient(){serviceCalls++;throw Error("unexpected service client")},
    };
    const exposed=vm.runInNewContext(code+(item.path.startsWith("send-sms")?"\nhandleSendSms":""),context);
    if(item.path.startsWith("send-sms"))handler=exposed;
    const req=new Request(url(item.query),{method:"POST",body:"{}",headers:{"Content-Type":"application/json"}});
    assert.equal((await handler!(req)).status,400,item.path);
    assert.equal(req.bodyUsed,false,item.path);
    assert.equal(serviceCalls,0,item.path);
  }
});
