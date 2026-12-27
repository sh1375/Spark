import { createClient } from "npm:@supabase/supabase-js@2.111.0";
import { requireFullAuthAccess } from "../_shared/requireFullAuthAccess.ts";
import { withCors } from "../_shared/cors.ts";
import { boundedBusinessJson } from "../_shared/boundedBusinessJson.ts";
import { scanDocument, attachmentDigest } from "../_shared/localDocumentScan.ts";
import { canonical, metadata, contentMatches } from "../_shared/chatPolicy.ts";
import { SAFIR_SEND_URL, SAFIR_UPLOAD_URL, SAFIR_UPLOAD_LIMIT, SAFIR_UUID, parseSafirDraft, safirBotId, safirPayload, safirFingerprint, safirResult, type SafirResult } from "../_shared/baleSafir.ts";

const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
const err=(code:string,status:number)=>reply({error:code},status);
function aal2(header:string):boolean{
  try{const b=header.replace(/^Bearer\s+/i,"").split(".")[1].replace(/-/g,"+").replace(/_/g,"/");return JSON.parse(atob(b.padEnd(Math.ceil(b.length/4)*4,"="))).aal==="aal2";}catch{return false;}
}
const goodKey=(v:unknown):v is string=>typeof v==="string"&&v.length>=8&&v.length<=4096&&!/[\s\x00-\x1f\x7f]/.test(v);
function rpcError(error:{code?:string}){
  return error.code==="PT409"?err("STALE",409):error.code==="PT429"?err("QUOTA",429):error.code==="22023"?err("INVALID",400):err("UNAVAILABLE",503);
}
async function providerCall(kind:"send"|"upload",key:string,body:string|FormData):Promise<SafirResult>{
  try{
    const headers:Record<string,string>={"api-access-key":key};
    if(kind==="send")headers["Content-Type"]="application/json";
    const response=await fetch(kind==="send"?SAFIR_SEND_URL:SAFIR_UPLOAD_URL,{method:"POST",headers,body,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(kind==="send"?6000:15000)});
    const parsed=await boundedBusinessJson(response,16384);
    if(!parsed.ok)return {state:"uncertain"};
    return safirResult(parsed.value,response.status,kind);
  }catch{return {state:"uncertain"};}
}
type Claim={id:string;claimed:boolean;state:string;provider_id?:string|null;provider_code?:number|null};
const existingResult=(c:Claim)=>({request_id:c.id,state:c.state==="reserved"?"uncertain":c.state,provider_id:c.provider_id??null,provider_code:c.provider_code??null});
const publicStatus=(c:Record<string,unknown>)=>({ready:true,enabled:c.enabled===true,configured:c.configured===true,bot_id:c.bot_id??null,revision:c.revision,updated_at:c.updated_at});
Deno.serve(withCors(async req=>{
  if(req.method==="OPTIONS")return new Response(null,{status:200});
  if(req.method!=="POST")return err("METHOD",405);
  try{
    const auth=await requireFullAuthAccess(req,true);
    if(!auth.ok||!auth.userClient||!auth.userId)return err("ACCESS",403);
    const actor=auth.userId;
    const role=await auth.userClient.rpc("is_current_security_admin");
    if(role.error||role.data!==true)return err("ACCESS",403);
    const q=new URL(req.url).searchParams;
    const uploading=q.get("upload")==="1";
    const parsed=uploading?null:await boundedBusinessJson(req,32768);
    if(parsed&&!parsed.ok)return err("INVALID",parsed.status);
    const p=parsed?.ok?parsed.value:{};
    const action=uploading?"upload":p.action;
    if(typeof action!=="string"||(!uploading&&action==="upload")||!["status","save","enable","disable","preview","send","upload"].includes(action))return err("INVALID",400);
    if(action!=="status"&&action!=="preview"){
      const verified=await auth.userClient.auth.getUser();
      if(verified.error||verified.data.user?.id!==actor||!aal2(req.headers.get("Authorization")||""))return err("MFA_REQUIRED",403);
    }
    const svc=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});
    const config=(name:string,bot:number|null=null,secret:string|null=null)=>svc.rpc("spark_safir_config_service",{p_action:name,p_actor:actor,p_bot_id:bot,p_api_key:secret});
    if(["status","save","enable","disable"].includes(action)){
      if(Object.keys(p).some(k=>!(action==="save"?["action","bot_id","api_key"]:["action"]).includes(k)))return err("INVALID",400);
      const bot=action==="save"?safirBotId(p.bot_id):null;
      const secret=action==="save"&&p.api_key!==undefined?p.api_key:null;
      if(action==="save"&&(!bot||(secret!==null&&!goodKey(secret))))return err("INVALID",400);
      const r=await config(action,bot,typeof secret==="string"?secret:null);
      if(r.error||!r.data)return r.error?rpcError(r.error):err("UNAVAILABLE",503);
      return reply(publicStatus(r.data));
    }
    const draft=uploading?null:parseSafirDraft(p.draft);
    if(!uploading&&(!draft||Object.keys(p).some(k=>!(action==="send"?["action","draft","confirm","revision"]:["action","draft"]).includes(k))))return err("INVALID",400);
    // Format-only preview never transmits data to the provider.
    if(action==="preview")return reply({ok:true,count:draft!.recipients.length,kind:Object.keys(draft!.message_data).find(k=>k!=="is_secure"),secure:draft!.message_data.is_secure===true});
    if(!uploading&&(p.confirm!==true||!Number.isSafeInteger(p.revision)))return err("CONFIRM_REQUIRED",400);
    if(uploading&&q.get("confirm")!=="1")return err("CONFIRM_REQUIRED",400);
    const r=await config("read");
    if(r.error||!r.data)return err("UNAVAILABLE",503);
    const c=r.data;
    const bot=safirBotId(c.bot_id), key=c.api_key, revision=c.revision;
    if(!c.enabled||!bot||!goodKey(key)||!Number.isSafeInteger(revision))return err("DISABLED",403);
    if((uploading?Number(q.get("revision")):p.revision)!==revision)return err("STALE",409);
    async function stillEnabled(){
      const current=await config("status");
      return !current.error&&current.data?.enabled===true&&current.data?.revision===revision;
    }
    async function attachmentAllowed(kind?:string,size?:number){
      const policy=await svc.rpc("spark_attachment_config",{a:actor,changes:null,reason:null});
      const v=policy.data;
      if(policy.error||!v)return false;
      return v.enabled===true&&v.stopped!==true&&(!kind||v[kind]===true)&&(!size||(Number.isFinite(v.max_mib)&&size<=v.max_mib*1024*1024));
    }
    async function complete(id:string,result:SafirResult){
      const r=await svc.rpc("spark_safir_complete_service",{p_actor:actor,p_id:id,p_state:result.state,p_provider_id:result.provider_id??null,p_provider_code:result.provider_code??null});
      return r.error||r.data!==true?{request_id:id,state:"uncertain",provider_id:null,provider_code:null}:{request_id:id,state:result.state,provider_id:result.provider_id??null,provider_code:result.provider_code??null};
    }
    if(uploading){
      if([...q.keys()].some(k=>!["upload","confirm","revision","size","ext","request_id"].includes(k)))return err("INVALID",400);
      const id=q.get("request_id")||"", ext=q.get("ext")||"", size=Number(q.get("size"));
      const type=(req.headers.get("Content-Type")||"").split(";")[0].trim();
      if(!SAFIR_UUID.test(id)||(!/^[a-z0-9]{1,5}$/.test(ext)&&ext!=="tar.gz")||!Number.isSafeInteger(size)||size<=0||size>SAFIR_UPLOAD_LIMIT)return err("SIZE_OR_TYPE",413);
      if(metadata("file."+ext,type,size)||canonical("file."+ext,type)!==type)return err("FORMAT",415);
      const kind=type.startsWith("image/")?"images":["zip","rar","7z","tar","gz","tar.gz","bz2","xz"].includes(ext)?"archives":"documents";
      if(!await attachmentAllowed(kind,size))return err("ATTACHMENTS_DISABLED",403);
      const length=req.headers.get("Content-Length");
      if(length!==null&&Number(length)!==size)return err("SIZE_OR_TYPE",413);
      if(!req.body)return err("INVALID",400);
      const bytes=new Uint8Array(size), reader=req.body.getReader(); let offset=0;
      const timer=setTimeout(()=>void reader.cancel().catch(()=>{}),15000);
      try{
        for(;;){const {done,value}=await reader.read();if(done)break;if(offset+value.length>size){void reader.cancel();return err("SIZE_OR_TYPE",413);}bytes.set(value,offset);offset+=value.length;}
      }finally{clearTimeout(timer);reader.releaseLock();}
      if(offset!==size||!contentMatches(bytes,type))return err("FORMAT",415);
      const fingerprint=await safirFingerprint(key,{actor,revision,kind:"upload",ext,type,digest:await attachmentDigest(bytes)});
      const claim=await svc.rpc("spark_safir_claim_service",{p_actor:actor,p_kind:"upload",p_revision:revision,p_ids:[{id,fingerprint,file_kind:kind,file_bytes:size}],p_file_id:null});
      if(claim.error||!Array.isArray(claim.data)||claim.data.length!==1)return claim.error?rpcError(claim.error):err("UNAVAILABLE",503);
      const row=claim.data[0] as Claim;if(!row.claimed)return reply(existingResult(row));
      const verdict=await scanDocument(bytes,ext,false,performance.now()+90000);
      if(typeof verdict!=="object"||verdict===null||verdict.status!=="clean"){
        await complete(id,{state:"rejected"});
        return err(verdict&&typeof verdict==="object"&&verdict.status==="rejected"?verdict.code:verdict==="busy"?"QUOTA":verdict==="reject"?"CONTENT":"SCANNER",422);
      }
      // Ensure the verified bytes, not a local object or caller URL, reach Safir.
      if(!await attachmentAllowed(kind,size)){await complete(id,{state:"rejected"});return err("ATTACHMENTS_DISABLED",403);}
      if(!await stillEnabled()){await complete(id,{state:"rejected"});return err("STALE",409);}
      const form=new FormData();form.append("file",new Blob([bytes],{type}),"spark."+ext);
      return reply(await complete(id,await providerCall("upload",key,form)));
    }
    const file=draft!.message_data.message?.file_id??null;
    async function fileAllowed(){
      if(!file)return true;
      const meta=await svc.rpc("spark_safir_file_metadata_service",{p_actor:actor,p_revision:revision,p_file_id:file});
      const v=meta.data;
      if(meta.error||!v||!["images","documents","archives"].includes(v.kind)||!Number.isSafeInteger(v.bytes)||v.bytes<=0)return false;
      return await attachmentAllowed(v.kind,v.bytes);
    }
    if(!await fileAllowed())return err("ATTACHMENTS_DISABLED",403);
    const jobs=await Promise.all(draft!.recipients.map(async recipient=>{
      const payload=safirPayload(bot,recipient,draft!.message_data);
      return {id:recipient.request_id,payload,fingerprint:await safirFingerprint(key,{actor,revision,payload})};
    }));
    const claim=await svc.rpc("spark_safir_claim_service",{p_actor:actor,p_kind:"send",p_revision:revision,p_ids:jobs.map(({id,fingerprint})=>({id,fingerprint})),p_file_id:file});
    if(claim.error||!Array.isArray(claim.data)||claim.data.length!==jobs.length)return claim.error?rpcError(claim.error):err("UNAVAILABLE",503);
    const rows=claim.data as Claim[];
    const results=[];
    // Small groups bound outbound concurrency; reservation and provider request_id
    // prevent duplicate sends when the browser retries or loses its response.
    for(let i=0;i<rows.length;i+=4){
      const enabledNow=await stillEnabled()&&await fileAllowed();
      const chunk=await Promise.all(rows.slice(i,i+4).map(async row=>{
        if(!row.claimed)return existingResult(row);
        if(!enabledNow)return await complete(row.id,{state:"rejected"});
        const j=jobs.find(x=>x.id===row.id);
        if(!j)return await complete(row.id,{state:"uncertain"});
        return await complete(row.id,await providerCall("send",key,JSON.stringify(j.payload)));
      }));
      results.push(...chunk);
    }
    return reply({results});
  }catch{return err("UNAVAILABLE",503);}
}));
