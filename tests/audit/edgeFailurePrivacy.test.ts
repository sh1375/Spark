import test from "node:test";
import assert from "node:assert/strict";
import { withCors } from "../../supabase/functions/_shared/cors.ts";
import { reportEdgeFailure, edgeResource } from "../../supabase/functions/_shared/edgeFailure.ts";
const origin="https://example.test";
const read=(k:string)=>k==="SPARK_ALLOWED_ORIGINS"?origin:undefined;
const sentinel="SECRET_test_token_123";
test("unexpected handler error is generic, no-store, logged with correlated incident ID and preserves allowed CORS",async()=>{
 const logs:string[]=[]; const old=console.error; console.error=(x)=>logs.push(String(x));
 try {
  const handler=withCors(async()=>{throw new Error(sentinel)},read);
  const response=await handler(new Request("https://example.test/functions/v1/delegate-meeting?token="+sentinel,{headers:{Origin:origin,Authorization:"Bearer "+sentinel}}));
  assert.equal(response.status,500); assert.equal(response.headers.get("cache-control"),"no-store"); assert.equal(response.headers.get("access-control-allow-origin"),origin);
  const body=await response.json(); assert.equal(body.error,"INTERNAL_ERROR"); assert.match(body.incidentId,/^[0-9a-f-]{36}$/); assert.equal(JSON.stringify(body).includes(sentinel),false);
  const logged=JSON.parse(logs[0]); assert.equal(logged.incidentId,body.incidentId); assert.equal(logged.component,"delegate-meeting"); assert.equal(logged.event,"UNHANDLED_EXCEPTION"); assert.equal(logs.join("").includes(sentinel),false); assert.ok(logged.timestamp.endsWith("Z"));
 } finally {console.error=old}
});
test("unknown names and attacker path are not logged",()=>{
 const logs:string[]=[]; const old=console.error; console.error=(x)=>logs.push(String(x));
 try { assert.equal(edgeResource(new Request("https://example.test/functions/v1/"+sentinel)),"edge"); reportEdgeFailure(sentinel,sentinel); assert.equal(logs.join("").includes(sentinel),false) }finally{console.error=old}
});
test("denied origin still fails before handler, and normal responses unchanged",async()=>{
 let calls=0; const handler=withCors(()=>{calls++;return Response.json({ok:true})},read);
 assert.equal((await handler(new Request("https://example.test",{headers:{Origin:"https://bad.test"}}))).status,403);assert.equal(calls,0);
 const response=await handler(new Request("https://example.test",{headers:{Origin:origin}}));assert.equal(response.status,200);assert.deepEqual(await response.json(),{ok:true});assert.equal(calls,1);
});
