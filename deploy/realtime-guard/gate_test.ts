import {SessionGate,makeVerifier,decodeUntrustedIdentity} from "./gate.ts";
const userId="11111111-1111-4111-8111-111111111111";
const sessionId="22222222-2222-4222-8222-222222222222";
const otherId="33333333-3333-4333-8333-333333333333";
function token(session=sessionId,role="authenticated",version=1):string{
 const enc=(s:unknown)=>btoa(JSON.stringify(s)).replace(/=/g,"").replace(/\+/g,"-").replace(/\//g,"_");
 return enc({alg:"HS256"})+"."+enc({sub:userId,session_id:session,role,version})+".syntheticsig";
}
function check(value:unknown,msg="assertion failed"):asserts value{if(!value)throw new Error(msg)}
const join=(tok:string,topic="realtime:test")=>JSON.stringify([1,1,topic,"phx_join",{access_token:tok,config:{private:true}}]);
const rotate=(tok:string)=>JSON.stringify([1,2,"realtime:test","access_token",{access_token:tok}]);
const outgoing=JSON.stringify([1,2,"realtime:test","broadcast",{secret:"synthetic"}]);
const inbound=JSON.stringify([1,2,"realtime:test","broadcast",{event:"synthetic",payload:{value:1}}]);
Deno.test("FULL verifier sends bearer only to fixed RPC and rejects anonymous, malformed, wrong identity, outage",async()=>{
 let seen=0,status="FULL",identity=sessionId;
 const fetcher=((url:URL,init:RequestInit)=>{
  seen++;check(url.href==="http://fixture.invalid/rest/v1/rpc/spark_realtime_authorize_v1");
  const headers=new Headers(init.headers);check(headers.get("Authorization")==="Bearer "+token());check(!url.search);
  return Promise.resolve(new Response(JSON.stringify({access_level:status,has_session:true,user_id:userId,session_id:identity}),{status:200}));
 }) as typeof fetch;
 const verify=makeVerifier(new URL("http://fixture.invalid/rest/v1/rpc/spark_realtime_authorize_v1"),"anonfixture",fetcher);
 check(await verify(token()));
 check(!await verify(token(sessionId,"anon")));check(!await verify("bad"));check(Number(seen)===1);
 status="BLOCKED";check(!await verify(token()));
 status="FULL";identity=otherId;check(!await verify(token()));
 const offline=makeVerifier(new URL("http://fixture.invalid"),"anonfixture",(()=>Promise.reject(new Error("down"))) as typeof fetch);
 check(!await offline(token()));
});
Deno.test("established session refuses both directions immediately after revocation, with same-token validation on every frame",async()=>{
 let alive=true,calls=0;
 const g=new SessionGate(async t=>{calls++;return alive?decodeUntrustedIdentity(t):null});
 check(!await g.outbound(outgoing));check(!await g.inbound(inbound));
 check(await g.inbound(join(token())));check(await g.outbound(outgoing));check(await g.inbound(inbound));check(Number(calls)===3);
 alive=false;
 check(!await g.outbound(outgoing));check(!await g.inbound(inbound));check(Number(calls)===5);
 check(!await g.inbound(JSON.stringify([1,3,"phoenix","heartbeat",{}])));
});
Deno.test("v1/v2 joins and same-session token refresh; reject session switch, unknown event, other topic",async()=>{
 const g=new SessionGate(async t=>decodeUntrustedIdentity(t));
 check(await g.inbound(JSON.stringify({topic:"realtime:test",event:"phx_join",payload:{access_token:token()},ref:"1"})));
 check(await g.inbound(rotate(token(sessionId,"authenticated",2))));
 check(!await g.inbound(rotate(token(otherId))));
 check(!await g.inbound(join(token(otherId),"realtime:second")));
 check(!await g.inbound(JSON.stringify([1,1,"realtime:test","unknown",{}])));
 check(!await g.inbound(JSON.stringify([1,1,"realtime:second","broadcast",{}])));
 check(await g.inbound(JSON.stringify([1,3,"phoenix","heartbeat",{}])));
});
Deno.test("binary broadcast only on authorized topic; stale binary fastlane denied",async()=>{
 let alive=true;const g=new SessionGate(async t=>alive?decodeUntrustedIdentity(t):null);
 const topic=new TextEncoder().encode("realtime:test"), event=new TextEncoder().encode("test");
 const binary=new Uint8Array(7+topic.length+event.length+2);binary.set([3,0,0,topic.length,event.length,0,1]);binary.set(topic,7);binary.set(event,7+topic.length);
 check(!await g.inbound(binary));check(await g.inbound(join(token())));
 check(await g.inbound(binary));check(await g.outbound(new Uint8Array([4,1])));
 check(!await g.inbound(new Uint8Array([0,1,2])));
 alive=false;check(!await g.inbound(binary));check(!await g.outbound(new Uint8Array([4,1])));
});
