import { boundedBusinessJson } from "../boundedBusinessJson.ts";

export type SmsVendorType = "najva_v1" | "najva_v2" | "faraz_rest" | "meli_rest" | "fara_rest" | "kavenegar_rest";
export const SMS_VENDOR_ORIGINS: Record<SmsVendorType,string> = {
  najva_v1: "https://sms.najva.com", najva_v2: "https://sms.najva.com",
  faraz_rest: "https://api.iranpayamak.com", meli_rest: "https://rest.payamak-panel.com",
  fara_rest: "https://rest.payamak-panel.com", kavenegar_rest: "https://api.kavenegar.com",
};
export type ProviderRequest = {url:string;init:RequestInit};
export type ProviderResult = {ok:boolean;status:string;entries?:unknown;code?:string;messageId?:string};

export function isNewSmsVendorType(value:unknown):value is SmsVendorType {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SMS_VENDOR_ORIGINS,value);
}
// Request URLs can contain provider credentials. Never include request URLs, headers,
// bodies, provider responses, or thrown network errors in logs or in client responses.
export async function executeProviderRequest(
  type:SmsVendorType, request:ProviderRequest, parser:(status:number,body:unknown)=>ProviderResult,
  signal?:AbortSignal, transport:typeof fetch=fetch
):Promise<ProviderResult> {
  const unknown=():ProviderResult=>({ok:false,status:"unknown",code:"SMS_PROVIDER_OUTCOME_UNKNOWN"});
  try {
    const url=new URL(request.url);
    if(url.protocol!=="https:"||url.origin!==SMS_VENDOR_ORIGINS[type]||url.username||url.password||url.hash)
      return {ok:false,status:"rejected",code:"SMS_PROVIDER_ORIGIN_NOT_ALLOWED"};
    const method=(request.init.method||"GET").toUpperCase();
    if(method!=="GET"&&method!=="POST")return {ok:false,status:"rejected",code:"SMS_PROVIDER_METHOD_NOT_ALLOWED"};
    const timeout=AbortSignal.timeout(12000);
    const response=await transport(url.toString(),{
      ...request.init,method,redirect:"error",cache:"no-store",
      signal:signal?AbortSignal.any([signal,timeout]):timeout
    });
    const parsed=await boundedBusinessJson(response,262144);
    if(!parsed.ok)return unknown();
    return parser(response.status,parsed.value);
  }catch{return unknown();}
}
