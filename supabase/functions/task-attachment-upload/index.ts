import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2.111.0";
import { taskAttachmentQuery } from "../_shared/operationQuery.ts";
import { withCors } from "../_shared/cors.ts";
import { requireFullAuthAccess, deniedResponse } from "../_shared/requireFullAuthAccess.ts";
import { businessMetadata, inspectBusinessAttachment, readBusinessBytes } from "../_shared/businessAttachmentScan.ts";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const corsHeaders={"Access-Control-Allow-Methods":"POST, OPTIONS","Access-Control-Allow-Headers":"Authorization, Apikey, Content-Type, X-Client-Info, X-Spark-File-Name"};
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{...corsHeaders,"Cache-Control":"no-store"}});
Deno.serve(withCors(async req=>{
  if(req.method==="OPTIONS")return new Response(null,{status:200,headers:corsHeaders});
  if(req.method!=="POST")return json({error:"INVALID"},405);
  const deadline=performance.now()+110_000;
  const auth=await requireFullAuthAccess(req);
  if(!auth.ok||!auth.userClient||!auth.userId||!uuid.test(auth.userId))return deniedResponse();
  const query=taskAttachmentQuery(req.url);
  if(!query)return json({error:"INVALID"},400);
  const task=query.get("task")??"";
  if(!uuid.test(task))return json({error:"INVALID"},400);
  const encoded=req.headers.get("x-spark-file-name")??"";
  if(!encoded||encoded.length>3072)return json({error:"TYPE"},415);
  let name:string;
  try{name=decodeURIComponent(encoded);}catch{return json({error:"TYPE"},415);}
  const type=(req.headers.get("content-type")??"").split(";")[0].trim();
  const size=Number(query.get("size"));
  const admission=businessMetadata(name,type,size);
  if(!admission.ok)return json({error:admission.code},admission.status);
  if(admission.mime!==type)return json({error:"TYPE"},415);
  // Same caller-visible task RLS used by the existing Storage membership policy.
  // Keep the final task_attachments insert in caller context to enforce its own RLS.
  const allowed=async()=>{
    const {data,error}=await auth.userClient!.from("tasks").select("id").eq("id",task)
      .or(`user_id.eq.${auth.userId},created_by_id.eq.${auth.userId},current_assignee_id.eq.${auth.userId}`).maybeSingle();
    return !error&&data?.id===task;
  };
  if(!await allowed())return json({error:"ACCESS"},403);
  const bytes=await readBusinessBytes(req,size);
  if(!bytes)return json({error:"SIZE"},413);
  const verdict=await inspectBusinessAttachment(bytes,admission.ext,admission.mime,deadline);
  if(!verdict.ok)return json({error:verdict.code},verdict.status);
  // Re-evaluate the user's task access after the potentially long scan.
  if(!await allowed())return json({error:"ACCESS"},403);
  const supabaseUrl=Deno.env.get("SUPABASE_URL")??"";
  const serviceRoleKey=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
  if(!supabaseUrl||!serviceRoleKey)return json({error:"UNAVAILABLE"},503);
  const admin=createClient(supabaseUrl,serviceRoleKey,{auth:{persistSession:false,autoRefreshToken:false}});
  const path=auth.userId+"/"+task+"/"+crypto.randomUUID()+"."+admission.ext;
  const {data:quota,error:quotaErr}=await admin.rpc("spark_reserve_attachment_storage_v1",{
    p_actor:auth.userId,p_bucket:"task-attachments",p_path:path,p_bytes:size
  });
  if(quotaErr)return json({error:"UNAVAILABLE"},503);
  if(quota!==true)return json({error:"QUOTA"},429);
  const {error:uploadErr}=await admin.storage.from("task-attachments").upload(path,bytes,{
    upsert:false,contentType:admission.mime,cacheControl:"0"
  });
  if(uploadErr)return json({error:"STORAGE"},503);
  const {data:row,error:rowErr}=await auth.userClient.from("task_attachments").insert({
    task_id:task,file_name:name,file_path:path,file_size:size,mime_type:admission.mime,uploaded_by:auth.userId
  }).select("id").single();
  if(rowErr||!row){
    // A lost response could follow a committed insert. Confirm using trusted
    // service role; only remove if no row refers to this exact generated path.
    const {data:reference,error:lookupErr}=await admin.from("task_attachments").select("id").eq("file_path",path).maybeSingle();
    if(!lookupErr && !reference)await admin.storage.from("task-attachments").remove([path]);
    if(reference)return json({attachment_id:reference.id,path});
    return json({error:"MESSAGE"},503);
  }
  return json({attachment_id:row.id,path});
}));
