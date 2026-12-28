import { buildNajvaRequest,parseNajvaResult } from "./najva.ts";
import { buildFarazRequest,parseFarazResult } from "./faraz.ts";
import { buildKavenegarRequest,parseKavenegarResult } from "./kavenegar.ts";
import { buildMeliRequest,parseMeliResult } from "./melipayamak.ts";
import { buildFaraRequest,parseFaraResult } from "./farapayamak.ts";
import { buildSmsIrRequest,parseSmsIrResult } from "./smsir.ts";
import { buildRahyabRequest,parseRahyabResult,buildRahyabRestRequest,parseRahyabRestResult } from "./rahyab.ts";
import { executeProviderRequest, SMS_VENDOR_ORIGINS,type SmsVendorType,type ProviderResult,type ProviderRequest } from "./providerHttp.ts";
export type RuntimeConnection={provider_type:SmsVendorType;api_url:string;api_key?:string;username?:string;password?:string;token?:string;line_number?:string};
export type CoreAction="connection"|"balance"|"send"|"delivery"|"profile"|"lines"|"templates"|"price";
type Draft={phone?:string;message?:string;messageId?:string;requestId?:string};
type Adapter={build:(p:RuntimeConnection,op:string,input:Record<string,unknown>)=>ProviderRequest;parse:(op:string,http:number,body:unknown)=>ProviderResult};
function adapter(p:RuntimeConnection,d:Draft):Adapter {
  const context={expectedRecipients:1,requestedIds:d.messageId?[d.messageId]:[]};
  switch(p.provider_type){
    case "rest":return {build:buildSmsIrRequest,parse:parseSmsIrResult};
    case "rahyab":return {build:buildRahyabRequest,parse:(op,h,b)=>parseRahyabResult(op,h,b,context)};
    case "rahyab_rest":return {build:buildRahyabRestRequest,parse:(op,h,b)=>parseRahyabRestResult(op,h,b,context)};
    case "najva_v1":case "najva_v2":return {build:buildNajvaRequest,parse:parseNajvaResult};
    case "faraz_rest":return {build:buildFarazRequest,parse:parseFarazResult};
    case "meli_rest":return {build:buildMeliRequest,parse:parseMeliResult};
    case "fara_rest":return {build:buildFaraRequest,parse:parseFaraResult};
    case "kavenegar_rest":return {build:buildKavenegarRequest,parse:parseKavenegarResult};
  }
}
function plan(p:RuntimeConnection,action:CoreAction,d:Draft):{op:string;input:Record<string,unknown>}|null{
  const type=p.provider_type;
  const empty=(op:string)=>({op,input:{}});
  if(action==="connection"){
    if(type==="najva_v2")return empty("health"); // reachability, not verified credentials
    if(type==="rahyab"||type==="rahyab_rest")return empty("account-info-xml");
    if(type==="kavenegar_rest")return empty("account-info");
    return empty("balance");
  }
  if(action==="balance"){
    if(type==="najva_v2")return null;
    if(type==="rahyab"||type==="rahyab_rest")return empty("account-info-xml");
    return empty(type==="kavenegar_rest"?"account-info":"balance");
  }
  if(action==="profile")return type==="faraz_rest"?empty("profile"):type==="kavenegar_rest"?empty("account-config"):null;
  if(action==="lines")return type==="rest"?empty("lines"):type==="fara_rest"?empty("numbers"):null;
  if(action==="templates")return type==="rest"?empty("templates"):type==="faraz_rest"?empty("patterns"):type==="meli_rest"?empty("list_patterns"):type==="kavenegar_rest"?empty("templates"):null;
  if(action==="price")return type==="fara_rest"?empty("base_price"):null;
  if(action==="send"){
    if(typeof d.phone!=="string"||!/^09\d{9}$/.test(d.phone)||typeof d.message!=="string"||!d.message.trim()||d.message.length>1600)return null;
    switch(type){
      case "najva_v2":return{op:"group",input:{receivers:[d.phone],message:d.message}};
      case "faraz_rest":return{op:"simple",input:{recipient:d.phone,text:d.message,idempotency_key:d.requestId}};
      case "meli_rest":case "fara_rest":return{op:"send",input:{to:d.phone,text:d.message}};
      default:return{op:"send",input:{recipient:d.phone,message:d.message}};
    }
  }
  if(action==="delivery"){
    if(typeof d.messageId!=="string"||!/^\d{1,20}$/.test(d.messageId))return null;
    const id=d.messageId;
    switch(type){
      case "najva_v2":return{op:"status",input:{messageids:[id]}};
      case "faraz_rest":return{op:"deliveryItems",input:{message_id:id,page:1,limit:20}};
      case "meli_rest":return{op:"delivery",input:{recId:id}};
      case "fara_rest":return{op:"delivery",input:{recID:id}};
      case "rahyab":case "rahyab_rest":return{op:"delivery",input:{returnIds:[id]}};
      default:return{op:"delivery",input:{messageId:id}};
    }
  }
  return null;
}
export async function invokeCoreSms(p:RuntimeConnection,action:CoreAction,draft:Draft,signal?:AbortSignal,transport:typeof fetch=fetch):Promise<ProviderResult>{
  try{
    // Do not redirect a saved connection's credentials to a different host.
    if(!p.api_url||new URL(p.api_url).origin!==SMS_VENDOR_ORIGINS[p.provider_type])
      return {ok:false,status:"rejected",code:"SMS_PROVIDER_CONFIG_INVALID"};
    const command=plan(p,action,draft);
    if(!command)return{ok:false,status:"rejected",code:"SMS_OPERATION_UNSUPPORTED"};
    const a=adapter(p,draft);
    const request=a.build(p,command.op,command.input);
    const result=await executeProviderRequest(p.provider_type,request,(h,b)=>a.parse(command.op,h,b),signal,transport);
    if(action==="send"&&result.ok&&result.status==="accepted"&&!result.messageId){
      return {ok:false,status:"unknown",code:"SMS_PROVIDER_RECEIPT_UNVERIFIED"};
    }
    if(action==="delivery"&&result.ok){
      if(p.provider_type==="faraz_rest"){
        const page=result.entries as {data?:Array<{request_id?:string;status?:string}>;total?:number}|undefined;
        if(!page?.data||page.data.length!==1||page.total!==1||page.data[0].request_id!==draft.messageId)return {ok:false,status:"unknown",code:"SMS_PROVIDER_RECEIPT_UNVERIFIED"};
        return {...result,status:page.data[0].status||"unknown",messageId:draft.messageId};
      }
      if(result.messageId&&result.messageId!==draft.messageId)return {ok:false,status:"unknown",code:"SMS_PROVIDER_RECEIPT_MISMATCH"};
    }
    return result;
  }catch{return{ok:false,status:"rejected",code:"SMS_PROVIDER_CONFIG_OR_INPUT_INVALID"};}
}
