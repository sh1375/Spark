import { Frame, frameSize, FRAME_MAX, MAX_QUEUED, MAX_QUEUED_BYTES, SessionGate, makeVerifier } from "./gate.ts";

const env=(key:string)=>Deno.env.get(key)||"";
// All configured upstreams must use the dedicated TLS listener together.
// Legacy loopback mode remains available until the entire coordinated cutover.
const upstreamKeys=["SPARK_RT_AUTH_URL","SPARK_RT_WEBSOCKET_UPSTREAM","SPARK_RT_BROADCAST_UPSTREAM"];
const internalTlsOrigin="https://127.0.0.1:8443";
const tlsMode=upstreamKeys.some(key=>env(key).startsWith("https:"));
function endpoint(key:string,fallback:string):URL{
  const defaultTarget=tlsMode?new URL(new URL(fallback).pathname,internalTlsOrigin).href:fallback;
  const value=new URL(env(key)||defaultTarget);
  if(tlsMode&&(value.origin!==internalTlsOrigin||value.pathname!==new URL(fallback).pathname))throw new Error("insecure or unexpected internal endpoint");
  if(!["http:","https:"].includes(value.protocol)||value.username||value.password||value.search||value.hash)throw new Error("invalid configured endpoint");
  return value;
}
const apikey=env("SPARK_RT_ANON_KEY");
if(!apikey||apikey.length>16384)throw new Error("missing trusted public anon key");
const authUrl=endpoint("SPARK_RT_AUTH_URL","http://127.0.0.1:8000/rest/v1/rpc/spark_realtime_authorize_v1");
const upstreamWs=endpoint("SPARK_RT_WEBSOCKET_UPSTREAM","http://127.0.0.1:8000/realtime/v1/websocket");
const upstreamBroadcast=endpoint("SPARK_RT_BROADCAST_UPSTREAM","http://127.0.0.1:8000/realtime/v1/api/broadcast");
const origins=new Set((env("SPARK_RT_ORIGINS")||"").split(",").map(s=>s.trim()).filter(Boolean));
if(!origins.size)throw new Error("no configured browser origins");
for(const origin of origins){const u=new URL(origin);if(u.origin!==origin||!["http:","https:"].includes(u.protocol))throw new Error("invalid browser origin");}
const verify=makeVerifier(authUrl,apikey);
const bind=env("SPARK_RT_BIND_HOST")||"127.0.0.1";
const port=Number(env("SPARK_RT_PORT")||8098);
if(!Number.isInteger(port)||port<1||port>65535)throw new Error("invalid bind port");

const MAX_CONNECTIONS=384;
let activeSockets=0,activeHttp=0;
function response(status:number,origin:string|null,body:string|null=null,type="text/plain;charset=utf-8"):Response{
  const headers=new Headers({"Content-Type":type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff","Vary":"Origin"});
  if(origin&&origins.has(origin)){
    headers.set("Access-Control-Allow-Origin",origin);
    headers.set("Access-Control-Allow-Methods","POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers","content-type, authorization, apikey, x-client-info");
  }
  return new Response(body,{status,headers});
}
function bytes(data:unknown):Frame|null {
  if(typeof data==="string")return data;
  if(data instanceof ArrayBuffer)return new Uint8Array(data);
  if(data instanceof Uint8Array)return data;
  return null;
}
function upgrade(req:Request,url:URL,origin:string|null):Response{
  const version=url.searchParams.get("vsn")||"1.0.0";
  if(!["1.0.0","2.0.0"].includes(version)||url.searchParams.get("apikey")!==apikey)return response(401,origin,"Unauthorized");
  // Forward ONLY trusted known parameters. Never accept access JWTs in URL.
  for(const name of url.searchParams.keys())if(!["vsn","apikey","log_level"].includes(name))return response(400,origin,"Unsupported parameters");
  if(activeSockets>=MAX_CONNECTIONS)return response(503,origin,"Unavailable");
  let down:WebSocket,httpResponse:Response;
  try {const result=Deno.upgradeWebSocket(req,{idleTimeout:90});down=result.socket;httpResponse=result.response;}
  catch{return response(400,origin,"Invalid WebSocket");}

  activeSockets++;
  const gate=new SessionGate(verify);
  let up:WebSocket|null=null, closed=false, count=0, queuedBytes=0, windowStart=Date.now(), rate=0;
  let queue=Promise.resolve();
  let resolveReady:(ok:boolean)=>void=()=>{};
  const ready=new Promise<boolean>(resolve=>{resolveReady=resolve});
  const firstFrame=setTimeout(()=>{if(!gate.bound)close(1008,"initial_auth_timeout")},10000);
  const connectTimer=setTimeout(()=>close(1013,"upstream_connect_timeout"),8000);
  function close(code=1008,reason="transport_closed") {
    if(closed)return;
    closed=true;console.warn(`Realtime guard close: ${reason} (${code})`);activeSockets--;clearTimeout(firstFrame);clearTimeout(connectTimer);resolveReady(false);
    try{if(down.readyState<2)down.close(code);}catch{}
    try{if(up&&up.readyState<2)up.close(code);}catch{}
  }
  function enqueue(direction:"in"|"out",value:unknown){
    if(closed)return;
    let frame=bytes(value);if(frame===null){close();return;}
    if(frameSize(frame)>FRAME_MAX){close(1009);return;}
    // Canonicalize client JSON before checking and forwarding: eliminate duplicate-key
    // parser discrepancies between Deno and the Phoenix serializer.
    if(direction==="in"&&typeof frame==="string"){try{frame=JSON.stringify(JSON.parse(frame));}catch{close();return;}}
    const size=frameSize(frame);if(size>FRAME_MAX){close(1009);return;}
    const now=Date.now();if(now-windowStart>=1000){windowStart=now;rate=0;}
    if(++rate>240||count>=MAX_QUEUED||queuedBytes+size>MAX_QUEUED_BYTES){close(1013);return;}
    count++;queuedBytes+=size;
    queue=queue.then(async()=>{
      if(closed)return;
      if(!await ready){close(1013);return}
      if(closed)return;
      const allowed=direction==="in"?await gate.inbound(frame):await gate.outbound(frame);
      if(!allowed||closed){close(1008,direction==="in"?"inbound_auth_or_protocol_denied":"outbound_auth_denied");return}
      const destination=direction==="in"?up:down;
      if(!destination||destination.readyState!==WebSocket.OPEN||destination.bufferedAmount+size>MAX_QUEUED_BYTES){close(1013);return}
      // Only after the independent trusted RPC succeeds do we relay anything.
      destination.send(typeof frame==='string'?frame:new Uint8Array(frame).buffer);
    }).catch(()=>close(1011)).finally(()=>{count--;queuedBytes-=size});
  }
  down.binaryType="arraybuffer";
  down.onopen=()=>{
    if(closed)return;
    try{
      const target=new URL(upstreamWs);target.protocol=target.protocol==="https:"?"wss:":"ws:";
      target.searchParams.set("apikey",apikey);target.searchParams.set("vsn",version);
      up=new WebSocket(target);
      up.binaryType="arraybuffer";
      up.onopen=()=>{clearTimeout(connectTimer);resolveReady(true)};
      up.onmessage=e=>enqueue("out",e.data);
      up.onerror=()=>close(1011,"upstream_socket_error");up.onclose=()=>close(1001,"upstream_socket_closed");
    }catch{close(1011)}
  };
  down.onmessage=e=>enqueue("in",e.data);
  down.onerror=()=>close(1011,"client_socket_error");down.onclose=()=>close(1001,"client_socket_closed");
  return httpResponse;
}

async function boundedBody(req:Request|Response):Promise<Uint8Array|null>{
  const contentLength=req.headers.get("content-length");
  if(contentLength!==null&&(!/^\d+$/.test(contentLength)||Number(contentLength)>FRAME_MAX))return null;
  const reader=req.body?.getReader();if(!reader)return new Uint8Array();
  const chunks:Uint8Array[]=[];let total=0;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("body timeout")),5000)});
  try{for(;;){const {done,value}=await Promise.race([reader.read(),deadline]);if(done)break;total+=value.byteLength;
    if(total>FRAME_MAX){void reader.cancel();return null;}chunks.push(value);}
    const result=new Uint8Array(total);let offset=0;for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length;}return result;
  }catch{void reader.cancel().catch(()=>{});return null}finally{clearTimeout(timer);}
}
async function broadcast(req:Request,origin:string|null):Promise<Response>{
  if(req.method==="OPTIONS")return response(204,origin);
  if(req.method!=="POST")return response(405,origin,"Method Not Allowed");
  if(activeHttp>=32)return response(503,origin,"Unavailable");
  const header=req.headers.get("authorization");
  if(!header||!/^Bearer [A-Za-z0-9._-]+$/.test(header)||req.headers.get("apikey")!==apikey)return response(401,origin,"Unauthorized");
  const token=header.slice(7);
  activeHttp++;
  try{
    if(!await verify(token))return response(401,origin,"Session terminated");
    const contentType=req.headers.get("content-type")||"";
    if(!/^application\/json(?:\s*;|$)/i.test(contentType))return response(415,origin,"Unsupported media type");
    const body=await boundedBody(req);if(!body)return response(413,origin,"Request too large");
    // Authorization is rechecked after buffering the body, directly before forwarding it.
    if(!await verify(token))return response(401,origin,"Session terminated");
    const upstream=await fetch(upstreamBroadcast,{method:"POST",headers:{"Authorization":header,"apikey":apikey,"Content-Type":contentType},body:new Uint8Array(body).buffer,redirect:"error",signal:AbortSignal.timeout(8000)});
    const result=await boundedBody(upstream);
    if(!result||!await verify(token))return response(401,origin,"Session terminated");
    const type=upstream.headers.get("content-type")?.startsWith("application/json")?"application/json":"text/plain;charset=utf-8";
    return response(upstream.status,origin,result.byteLength?new TextDecoder().decode(result):null,type);
  }catch{return response(503,origin,"Unavailable")}finally{activeHttp--;}
}

Deno.serve({hostname:bind,port,onListen:()=>console.log("Spark Realtime guard ready")},(req)=>{
  const origin=req.headers.get("origin");if(origin&&!origins.has(origin))return response(403,null,"Forbidden");
  const url=new URL(req.url);
  // No generic fallback to Kong: every externally routed Realtime path is guarded or denied.
  if(url.pathname==="/realtime/v1/websocket"&&req.method==="GET"&&req.headers.get("upgrade")?.toLowerCase()==="websocket")return upgrade(req,url,origin);
  if(url.pathname==="/realtime/v1/api/broadcast"&&!url.search)return broadcast(req,origin);
  return response(404,origin,"Not Found");
});
