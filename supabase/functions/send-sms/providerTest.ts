import { boundedBusinessJson } from "../_shared/boundedBusinessJson.ts";
import { invokeCoreSms,type CoreAction,type RuntimeConnection } from "../_shared/smsProviders/providerRuntime.ts";
import { isSupportedSmsVendorType } from "../_shared/smsProviders/providerHttp.ts";
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actions=new Set(["connection","balance","send","delivery","profile","lines","templates","price"]);
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
function aal2(header:string):boolean{
  try{const b=header.replace(/^Bearer\s+/i,"").split(".")[1].replace(/-/g,"+").replace(/_/g,"/");return JSON.parse(atob(b.padEnd(Math.ceil(b.length/4)*4,"="))).aal==="aal2";}catch{return false;}
}
export async function handleProviderTest(req:Request,svc:any,userClient:any,actor:string):Promise<Response>{
  try{
    if(!uuid.test(actor)||!userClient)return json({ok:false,code:"ACCESS"},403);
    const role=await userClient.rpc("is_current_security_admin");
    if(role.error||role.data!==true)return json({ok:false,code:"ACCESS"},403);
    const parsed=await boundedBusinessJson(req,8192);
    if(!parsed.ok)return json({ok:false,code:"INVALID"},parsed.status);
    const p=parsed.value;
    if(typeof p.action!=="string"||!actions.has(p.action)||typeof p.providerId!=="string"||!uuid.test(p.providerId)||typeof p.requestId!=="string"||!uuid.test(p.requestId))return json({ok:false,code:"INVALID"},400);
    const action=p.action as CoreAction;
    const allowed=["action","providerId","requestId",...(action==="send"?["phone","message","confirm"]:action==="delivery"?["messageId"]:[])];
    if(Object.keys(p).some(k=>!allowed.includes(k)))return json({ok:false,code:"INVALID"},400);
    if(action==="send"){
      if(p.confirm!==true||typeof p.phone!=="string"||!/^09\d{9}$/.test(p.phone)||typeof p.message!=="string"||!p.message.trim()||p.message.length>1600)return json({ok:false,code:"INVALID"},400);
      const verified=await userClient.auth.getUser();
      if(verified.error||verified.data.user?.id!==actor||!aal2(req.headers.get("Authorization")||""))return json({ok:false,code:"MFA_REQUIRED"},403);
    }
    const messageId=typeof p.messageId==="string"?p.messageId:undefined;
    if(action==="delivery"&&(!messageId||!/^\d{1,20}$/.test(messageId)))return json({ok:false,code:"INVALID"},400);
    const row=await svc.from("sms_providers").select("id,provider_type,api_url,api_key,username,password,token,line_number").eq("id",p.providerId).maybeSingle();
    if(row.error||!row.data||!isSupportedSmsVendorType(row.data.provider_type))return json({ok:false,code:"PROVIDER_NOT_CONFIGURED"},404);
    const reserved=await svc.rpc("spark_sms_test_claim_service",{p_actor:actor,p_provider:p.providerId,p_request:p.requestId,p_operation:action,p_receipt:messageId??null});
    if(reserved.error||!reserved.data)return json({ok:false,code:reserved.error?.code==="PT429"?"RATE_LIMIT":reserved.error?.code==="42501"?"RECEIPT_NOT_AVAILABLE":"UNAVAILABLE"},reserved.error?.code==="PT429"?429:reserved.error?.code==="42501"?403:503);
    if(reserved.data.claimed!==true)return json({ok:reserved.data.state==="accepted"||reserved.data.state==="ok"||reserved.data.state==="delivered",status:reserved.data.state,messageId:reserved.data.receipt||null,code:reserved.data.code||null,replayed:true});
    const result=await invokeCoreSms(row.data as RuntimeConnection,action,{phone:typeof p.phone==="string"?p.phone:undefined,message:typeof p.message==="string"?p.message:undefined,messageId,requestId:p.requestId},req.signal);
    const status=result.status;
    const receipt=action==="send"&&result.ok&&status==="accepted"&&result.messageId&&/^\d{1,20}$/.test(result.messageId)?result.messageId:null;
    const state=action==="send"?(receipt?"accepted":status==="rejected"?"rejected":"unknown"):!result.ok?"unknown":status==="delivered"?"delivered":["failed","undelivered","delivery-failure","send-failure","not_delivered"].includes(status)?"failed":status==="blocked"||status==="blacklist"?"blocked":action==="delivery"?"pending":"ok";
    const code=typeof result.code==="string"&&/^[A-Za-z0-9_-]{1,100}$/.test(result.code)?result.code:null;
    const done=await svc.rpc("spark_sms_test_finish_service",{p_actor:actor,p_provider:p.providerId,p_request:p.requestId,p_state:state,p_receipt:receipt,p_code:code});
    if(done.error||done.data!==true)return json({ok:false,status:"unknown",code:"RECORD_UNAVAILABLE"},503);
    return json({...result,...(action==="send"?{ok:state==="accepted",status:state,messageId:receipt}:{}),code,requestId:p.requestId});
  }catch{return json({ok:false,status:"unknown",code:"UNAVAILABLE"},503);}
}
