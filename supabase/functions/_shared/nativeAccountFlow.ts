import { authDbConnection } from "./scopedAuthDb.ts";
import { canonical32,nativeSmsConfig,nativeSmsEnabled } from "./nativeSmsConfig.ts";
import { connectionHeaders } from "./sessionConnection.ts";
import { hmacSha256Hex } from "./crypto.ts";
export type AccountKind="register"|"reset";
type Step="request"|"verify"|"complete";
type Handler=(req:Request)=>Promise<Response>|Response;
const {db,scoped}=authDbConnection(Deno.env.get("SPARK_ACCOUNT_DB_URL")||"","spark_account_flow");
const encoder=new TextEncoder();
const b64url=(b:Uint8Array)=>btoa(String.fromCharCode(...b)).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const random=()=>b64url(crypto.getRandomValues(new Uint8Array(32)));
const digest=async(s:string)=>b64url(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(s))));
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const kind=(v:unknown):v is AccountKind=>v==="register"||v==="reset";
const json=(data:unknown,status:number)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Cache-Control":"no-store","Pragma":"no-cache","Referrer-Policy":"no-referrer"}});
const denied=()=>json({ok:false,code:"ACCOUNT_FLOW_INVALID",error:"درخواست معتبر نیست. از سامانه دوباره شروع کنید."},403);
const unavailable=()=>json({ok:false,code:"ACCOUNT_FLOW_UNAVAILABLE",error:"سرویس موقتاً در دسترس نیست."},503);
// Bound input before parsing even if the request uses chunked encoding.
async function boundedBody(req:Request,max:number):Promise<Record<string,unknown>|null>{
  if(!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")||!req.body)return null;
  const reader=req.body.getReader(), chunks:Uint8Array[]=[];let len=0;
  try{
    while(true){const {done,value}=await reader.read();if(done)break;len+=value.byteLength;if(len>max){void reader.cancel();return null;}chunks.push(value);}
    const bytes=new Uint8Array(len);let pos=0;for(const c of chunks){bytes.set(c,pos);pos+=c.length;}
    const v=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes));
    return v&&typeof v==="object"&&!Array.isArray(v)?v:null;
  }catch{return null;}finally{reader.releaseLock();}
}
export async function accountFlowEndpoint(req:Request):Promise<Response>{
  const config=nativeSmsEnabled?nativeSmsConfig():null;
  if(!config||!db)return unavailable();
  const origin=req.headers.get("Origin");
  if(req.method!=="POST"||(origin!==config.appOrigin&&origin!==config.authOrigin))return denied();
  const b=await boundedBody(req,1024);
  if(!b||!kind(b.kind))return denied();
  const flowKind=b.kind;
  try{
    if(b.operation==="start"&&Object.keys(b).length===2){
      const ip=connectionHeaders(req)["x-spark-client-ip"];
      if(!ip)return unavailable();
      const ipHash=await hmacSha256Hex(config.key,"spark-account-start-v1|"+ip);
      const grant=random(),grantHash=await digest(grant);
      const allowed=scoped?(await db`select spark_worker_api.account_start(${ipHash},${grantHash},${flowKind}) as ok`)[0]?.ok===true:await db.begin(async tx=>{
        // Independent, shared per-IP start budget; no user-controlled IP headers.
        const rows=await tx`insert into private.spark_account_start_rate(ip_hash,window_id,starts)
          values(${ipHash},floor(extract(epoch from clock_timestamp())/300)::bigint,1)
          on conflict(ip_hash,window_id) do update set starts=spark_account_start_rate.starts+1
          where spark_account_start_rate.starts<60 returning starts`;
        if(rows.length!==1)return false;
        await tx`delete from private.spark_account_start_rate where window_id<floor(extract(epoch from clock_timestamp())/300)::bigint-1`;
        await tx`delete from private.spark_account_flows where coalesce(flow_expires_at,grant_expires_at)<=clock_timestamp()`;
        await tx`insert into private.spark_account_flows(grant_hash,kind,grant_expires_at) values(${grantHash},${flowKind},clock_timestamp()+interval '90 seconds')`;
        return true;
      });
      return allowed?json({ok:true,grant},200):json({ok:false,code:"RATE_LIMITED",error:"تعداد درخواست‌ها بیش از حد مجاز است."},429);
    }
    if(b.operation==="redeem"&&Object.keys(b).length===3&&origin===config.authOrigin&&canonical32(b.grant)){
      const token=random(),flowHash=await digest(token),grantHash=await digest(b.grant);
      // Exact kind, expiry, single atomic update; a grant cannot be reused.
      const rows=scoped?await db`select spark_worker_api.account_redeem(${grantHash},${flowHash},${flowKind}) as ok`:await db`update private.spark_account_flows set flow_hash=${flowHash},stage='ready',flow_expires_at=clock_timestamp()+interval '15 minutes'
        where grant_hash=${grantHash} and kind=${flowKind} and stage='start' and flow_hash is null and grant_expires_at>clock_timestamp() returning kind`;
      return (scoped?rows[0]?.ok===true:rows.length===1)?json({ok:true,token,expires_in:900},200):denied();
    }
    return denied();
  }catch{return unavailable();}
}
export function withNativeAccountFlow(operation:AccountKind,step:Step,handler:Handler):Handler {
  return async(req)=>{
    if(!nativeSmsEnabled||req.method==="OPTIONS")return handler(req);
    const config=nativeSmsConfig();
    if(!config||!db)return unavailable();
    const token=req.headers.get("X-Spark-Account-Flow");
    if(req.method!=="POST"||req.headers.get("Origin")!==config.authOrigin||!canonical32(token))return denied();
    const flowHash=await digest(token);const lease=crypto.randomUUID();
    let challenge:string|null=null;
    if(step!=="request"){
      const b=await boundedBody(req.clone(),8192);
      if(!b||!uuid(b.challenge_id))return denied();
      challenge=b.challenge_id;
    }
    try{
      // Reserve exactly one in-flight attempt before any side effects.
      const rows=scoped?await db`select spark_worker_api.account_reserve(${flowHash},${operation},${step},${challenge}::uuid,${lease}::uuid) as ok`:await db`update private.spark_account_flows set lease=${lease}::uuid,lease_until=clock_timestamp()+interval '70 seconds',
        requests=requests+case when ${step}='request' then 1 else 0 end,
        verifies=verifies+case when ${step}='verify' then 1 else 0 end,
        completes=completes+case when ${step}='complete' then 1 else 0 end
        where flow_hash=${flowHash} and kind=${operation} and flow_expires_at>clock_timestamp()
        and (lease_until is null or lease_until<=clock_timestamp())
        and ((${step}='request' and stage in ('ready','challenge') and requests<4)
         or (${step}='verify' and stage='challenge' and verifies<10 and challenge_id=${challenge}::uuid)
         or (${step}='complete' and kind='reset' and stage='verified' and completes<3 and challenge_id=${challenge}::uuid))
        returning stage`;
      if(scoped?rows[0]?.ok!==true:rows.length!==1)return denied();
      try{
        const response=await handler(req);
        if(response.ok){
          const body=await response.clone().json().catch(()=>null);
          if(step==="request"&&body&&uuid(body.challenge_id)){
            if(scoped){if((await db`select spark_worker_api.account_finish(${flowHash},${lease}::uuid,'challenge',${body.challenge_id}::uuid) as ok`)[0]?.ok!==true)return unavailable();}
            else await db`update private.spark_account_flows set stage='challenge',challenge_id=${body.challenge_id}::uuid where flow_hash=${flowHash} and lease=${lease}::uuid`;
          }else if(step==="verify"&&body?.ok===true){
            const next=operation==="register"?"done":"verified";
            if(operation==="reset"&&typeof body.reset_token!=="string")return unavailable();
            if(scoped){if((await db`select spark_worker_api.account_finish(${flowHash},${lease}::uuid,${next},null::uuid) as ok`)[0]?.ok!==true)return unavailable();}
            else await db`update private.spark_account_flows set stage=${next} where flow_hash=${flowHash} and lease=${lease}::uuid`;
          }else if(step==="complete"&&body?.ok===true){
            if(scoped){if((await db`select spark_worker_api.account_finish(${flowHash},${lease}::uuid,'done',null::uuid) as ok`)[0]?.ok!==true)return unavailable();}
            else await db`update private.spark_account_flows set stage='done' where flow_hash=${flowHash} and lease=${lease}::uuid`;
          }
        }
        const headers=new Headers(response.headers);headers.set("Cache-Control","no-store");headers.set("Pragma","no-cache");
        return new Response(response.body,{status:response.status,headers});
      }finally{
        if(scoped)await db`select spark_worker_api.account_release(${flowHash},${lease}::uuid)`;
        else await db`update private.spark_account_flows set lease=null,lease_until=null where flow_hash=${flowHash} and lease=${lease}::uuid`;
      }
    }catch{return unavailable();}
  };
}
