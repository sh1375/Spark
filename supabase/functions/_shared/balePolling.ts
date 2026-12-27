import { baleBotApiUrl } from "./baleUrls.ts";
import { readBoundedJson } from "./baleBotAdminPolicy.ts";
type Obj=Record<string,unknown>;
type RpcClient={rpc:(name:string,params?:Record<string,unknown>)=>PromiseLike<{data:any;error:any}>};
const obj=(v:unknown):v is Obj=>!!v&&typeof v==="object"&&!Array.isArray(v);
const safeId=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v!==0;
type PollItem={update_id:number;command:"ignore"|"start"|"help"|"invalid"|"link";chat_id?:string;nonce?:string};
type PollStatus="ready"|"provider_unavailable"|"blocked_webhook"|"gateway_active"|"invalid_response"|"processing_error";
const replyText:Record<string,string>={
 start:"سلام! برای دریافت اعلان‌های سامانه، از بخش پروفایل روی «اتصال به بله» کلیک کنید.",
 help:"برای اتصال حساب، از بخش پروفایل سامانه پیوند یک‌بارمصرف دریافت کنید. /start برای شروع و /help برای راهنما در دسترس است.",
 linked:"✅ اتصال شما با موفقیت انجام شد. از این پس اعلان‌های جلسه را اینجا دریافت می‌کنید.",
 invalid:"لینک اتصال نامعتبر یا منقضی است؛ لطفاً از سامانه پیوند اتصال جدید بگیرید.",
};
// Only update identifiers + supported private command metadata reach PostgreSQL.
// No payload, text, payment/contact/location data, or display name is persisted.
export function parseBalePollBatch(input:unknown):PollItem[]|null{
 if(!Array.isArray(input)||input.length>10)return null;
 const result:PollItem[]=[];
 for(const raw of input){
  if(!obj(raw)||typeof raw.update_id!=="number"||!Number.isSafeInteger(raw.update_id)||raw.update_id<0||raw.update_id>=Number.MAX_SAFE_INTEGER)return null;
  const item:PollItem={update_id:raw.update_id,command:"ignore"};
  const m=raw.message;
  if(obj(m)&&obj(m.chat)&&m.chat.type==="private"&&safeId(m.chat.id)&&typeof m.text==="string"&&m.text.length<=256&&(!obj(m.from)||m.from.is_bot!==true)){
   const text=m.text.trim();
   const start=text.match(/^\/start(?:@\w+)?(?:[\s=]+(\S+))?$/i);
   if(/^\/help(?:@\w+)?$/i.test(text)){item.command="help";item.chat_id=String(m.chat.id);}
   else if(start){item.chat_id=String(m.chat.id);item.command=start[1]?/^[0-9a-f]{64}$/.test(start[1])?"link":"invalid":"start";if(item.command==="link")item.nonce=start[1];}
  }
  result.push(item);
 }
 result.sort((a,b)=>a.update_id-b.update_id);
 if(new Set(result.map(i=>i.update_id)).size!==result.length)return null;
 return result;
}
async function provider(token:string,method:string,body:Obj,fetcher:typeof fetch,maxBytes=262144){
 const url=baleBotApiUrl(token,method);if(!url)throw Error("INVALID_TOKEN");
 const res=await fetcher(url,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),redirect:"error",cache:"no-store",signal:AbortSignal.timeout(4000)});
 let parsed:unknown;try{parsed=await readBoundedJson(res,maxBytes);}catch{return {status:res.status,result:null,ok:false};}
 return {status:res.status,result:obj(parsed)?parsed.result:null,ok:res.ok&&obj(parsed)&&parsed.ok===true};
}
export async function baleWebhookAbsent(token:string,fetcher:typeof fetch=fetch):Promise<boolean|null>{
 try{const r=await provider(token,"getWebhookInfo",{},fetcher,16384);if(!r.ok||!obj(r.result)||typeof r.result.url!=="string")return null;return r.result.url==="";}catch{return null;}
}
export async function runBalePoll(client:RpcClient,gatewayReady:boolean,fetcher:typeof fetch=fetch):Promise<{state:string;processed?:number}>{
 const claimed=await client.rpc("spark_bale_poll_claim_service");
 if(claimed.error||!obj(claimed.data))return {state:"unavailable"};
 const claim=claimed.data;
 if(claim.state!=="claimed")return {state:claim.state==="disabled"?"disabled":"busy"};
 const lease=claim.lease_id,token=claim.token,offset=claim.offset;
 let status:PollStatus="processing_error",processed=0;
 try{
  if(typeof lease!=="string"||typeof token!=="string"||!baleBotApiUrl(token,"getUpdates"))return {state:status};
  if(gatewayReady){status="gateway_active";return {state:status};}
  const absent=await baleWebhookAbsent(token,fetcher);
  if(absent!==true){status=absent===false?"blocked_webhook":"provider_unavailable";return {state:status};}
  const body:Obj={limit:10,timeout:0};
  if(offset!==null&&offset!==undefined){
   if(typeof offset!=="number"||!Number.isSafeInteger(offset)||offset<0)return {state:status};
   body.offset=offset;
  }
  let response;try{response=await provider(token,"getUpdates",body,fetcher);}catch{status="provider_unavailable";return {state:status};}
  if(!response.ok){status=response.status===409?"blocked_webhook":"provider_unavailable";return {state:status};}
  const items=parseBalePollBatch(response.result);
  if(!items){status="invalid_response";return {state:status};}
  const applied=await client.rpc("spark_bale_poll_apply_service",{p_lease:lease,p_items:items});
  if(applied.error||!Array.isArray(applied.data))return {state:status};
  // Binding and acknowledgement cursor have committed. Replies are bounded
  // best-effort and never retried; they do not control the linkage outcome.
  status="ready";processed=items.length;
  const current=await client.rpc("spark_bale_poll_config_service",{p_action:"status"});
  if(!current.error&&current.data?.enabled===true&&current.data?.busy===true&&current.data?.revision===claim.revision){
    const replies=applied.data.filter((r:unknown)=>obj(r)&&typeof r.chat_id==="string"&&typeof r.reply==="string"&&Object.hasOwn(replyText,r.reply)).slice(0,5);
    await Promise.allSettled(replies.map((r:{chat_id:string;reply:string})=>provider(token,"sendMessage",{chat_id:r.chat_id,text:replyText[r.reply]},fetcher,16384)));
  }
  return {state:status,processed};
 }catch{return {state:status,processed};}
 finally{if(typeof lease==="string")await client.rpc("spark_bale_poll_finish_service",{p_lease:lease,p_status:status}).then(()=>undefined,()=>undefined);}
}
