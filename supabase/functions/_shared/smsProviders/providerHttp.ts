import { boundedBusinessJson } from "../boundedBusinessJson.ts";

export type NewSmsVendorType = "najva_v1" | "najva_v2" | "faraz_rest" | "meli_rest" | "fara_rest" | "kavenegar_rest";
export type SmsVendorType = NewSmsVendorType | "rest" | "rahyab" | "rahyab_rest";
export const SMS_VENDOR_ORIGINS: Record<SmsVendorType,string> = {
  najva_v1: "https://sms.najva.com", najva_v2: "https://sms.najva.com",
  faraz_rest: "https://api.iranpayamak.com", meli_rest: "https://rest.payamak-panel.com",
  fara_rest: "https://rest.payamak-panel.com", kavenegar_rest: "https://api.kavenegar.com",
  rest: "https://api.sms.ir", rahyab: "https://rahyabbulk.ir:8443", rahyab_rest: "https://rahyabbulk.ir:8443",
};
export type ProviderRequest = {url:string;init:RequestInit};
export type ProviderResult = {ok:boolean;status:string;entries?:unknown;code?:string;messageId?:string};

export function isSupportedSmsVendorType(value:unknown):value is SmsVendorType {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SMS_VENDOR_ORIGINS,value);
}
export function isNewSmsVendorType(value:unknown):value is NewSmsVendorType {
  return isSupportedSmsVendorType(value) && !["rest","rahyab","rahyab_rest"].includes(value);
}
async function boundedText(response:Response,limit=262144):Promise<string|null>{
  const declared=response.headers.get("content-length");
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>limit))return null;
  if(!response.body)return null;
  const reader=response.body.getReader(), data=new Uint8Array(limit);
  let length=0;
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;if(length+value.length>limit){void reader.cancel().catch(()=>{});return null;}data.set(value,length);length+=value.length;}
    return new TextDecoder("utf-8",{fatal:true}).decode(data.subarray(0,length));
  }catch{return null;}finally{reader.releaseLock();}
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
    if(type==="rahyab"||type==="rahyab_rest"){
      const raw=await boundedText(response);return raw===null?unknown():parser(response.status,raw);
    }
    // SMS.ir documents text/plain as a possible JSON media type; response shape is
    // still independently checked by its adapter.
    if(type==="rest"&&(response.headers.get("content-type")||"").split(";")[0].trim()==="text/plain"){
      const raw=await boundedText(response);return raw===null?unknown():parser(response.status,JSON.parse(raw));
    }
    const parsed=await boundedBusinessJson(response,262144);
    if(!parsed.ok)return unknown();
    return parser(response.status,parsed.value);
  }catch{return unknown();}
}
