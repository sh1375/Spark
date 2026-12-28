// Public diagnostics are an allowlisted projection, not redaction of arbitrary
// provider content. Business receipt IDs have their own bounded field.
const allowedPaths=new Set(["/ip.ashx","/url/GetInfoXML.ashx","/url/send.ashx","/url/receive.ashx","/url/delivery.ashx","/v1/credit","/v1/send/likeToLike"]);
export function diagnosticUrl(url:string,path:string):string {
  try {
    const value=new URL(url);
    if(value.protocol!=="https:"||value.username||value.password||!allowedPaths.has(path))return "[configured endpoint]";
    return value.origin+path;
  }catch{return "[configured endpoint]";}
}
export function diagnosticForm(fields:Record<string,string>):string {
  const keys=["username","password","from","to","farsi","message","LastRowID","ReturnIDs"];
  const output=new URLSearchParams();
  for(const key of keys)if(Object.hasOwn(fields,key))output.set(key,key==="farsi"&&["true","false"].includes(fields[key])?fields[key]:"[redacted]");
  return output.toString();
}
export async function readProviderText(response:Response,limit=512*1024):Promise<string|null>{
  const declared=response.headers.get("content-length");
  if(declared!==null&&(!/^\d+$/.test(declared)||Number(declared)>limit)){
    await response.body?.cancel().catch(()=>undefined);return null;
  }
  if(!response.body)return "";
  const reader=response.body.getReader(),bytes=new Uint8Array(limit);let used=0;
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;if(value.byteLength>limit-used){void reader.cancel().catch(()=>undefined);return null;}bytes.set(value,used);used+=value.byteLength;}
    return new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,used));
  }catch{return null;}finally{reader.releaseLock();}
}
export function providerError(value:unknown,status?:number):string{
  if(typeof status==="number"&&Number.isInteger(status)&&status>=400&&status<=599)return "خطای ارتباط با سرویس پیامک (HTTP "+status+")";
  const lower=typeof value==="string"?value.toLowerCase():"";
  if(lower.includes("timeout")||lower.includes("زمان‌بر"))return "اتصال به سرویس پیامک زمان‌بر شد (timeout)";
  if(lower.includes("authentication")||lower.includes("username or password")||lower.includes("password is empty")||lower.includes("username is empty"))return "احراز هویت سرویس پیامک ناموفق بود";
  if(lower.includes("authorization")||lower.includes("ip not registered")||lower.includes("ip is invalid"))return "دسترسی به سرویس پیامک مجاز نیست؛ تنظیمات IP و مجوز سرویس را بررسی کنید";
  if(lower.includes("credit")&&(lower.includes("not enough")||lower.includes("insufficient")))return "اعتبار پنل پیامک کافی نیست";
  if(lower.includes("blacklist")||lower.includes("blocked"))return "سرویس پیامک گیرنده را نپذیرفت";
  if(lower.includes("mobile")&&(lower.includes("format")||lower.includes("prefix")))return "فرمت شماره گیرنده نامعتبر است";
  if(lower.includes("max requests")||lower.includes("rate limit"))return "محدودیت تعداد درخواست سرویس پیامک";
  return "درخواست سرویس پیامک ناموفق بود";
}
const knownCodes=new Set(["DELIVERY_OUTCOME_UNKNOWN","PROVIDER_TIMEOUT","PROVIDER_TRANSPORT_ERROR","PROVIDER_HTTP_ERROR","PROVIDER_REJECTED","PROVIDER_ERROR","SMS_PROVIDER_REJECTED","SMS_PROVIDER_TIMEOUT","SMS_PROVIDER_CONNECTION_FAILED","SMS_DISPATCH_FAILED","SMS_PROVIDER_CONFIG_INVALID","SMS_PROVIDER_ROUTE_NOT_ENABLED","SMS_PROVIDER_SINGLE_SEND_REQUIRED","SMS_PROVIDER_TYPE_UNSUPPORTED","SMS_PROVIDER_MODE_MISMATCH","SMS_PROVIDER_ORIGIN_NOT_ALLOWED","SMS_HTTPS_REQUIRED","INVALID_REQUEST","SMS_DELIVERY_POLICY_ERROR","DEFERRED_BY_SMS_POLICY","DUPLICATE_DEFERRED_SMS"]);
const knownStates=new Set(["sent","accepted","success","partial_success","partial","error","failed","pending","skipped","unknown","rejected","deferred"]);
export function safeProviderCode(value:unknown,fallback="PROVIDER_ERROR"):string{
  return typeof value==="string"&&knownCodes.has(value)?value:fallback;
}
export function receiptId(value:unknown):string|null{
  if(typeof value==="number")return Number.isSafeInteger(value)&&value>0?String(value):null;
  return typeof value==="string"&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value)&&value!=="0"?value:null;
}
export function receiptIds(value:unknown):Array<string|null>{
  return Array.isArray(value)&&value.length<=512?value.map(receiptId):[];
}
export function providerCost(value:unknown):number|null{
  if(typeof value!=="number"&&(typeof value!=="string"||!/^\d{1,15}(?:\.\d{1,8})?$/.test(value)))return null;
  const n=Number(value);return Number.isFinite(n)&&n>=0&&n<=Number.MAX_SAFE_INTEGER?n:null;
}
export function safeDispatchSummary(input:unknown){
  const x:Record<string,unknown>=input!==null&&typeof input==="object"&&!Array.isArray(input)?input as Record<string,unknown>:{};
  const ok=x.ok===true;
  const rawFailures=x.response&&typeof x.response==="object"&&!Array.isArray(x.response)?(x.response as Record<string,unknown>).failures:undefined;
  const statuses=Array.isArray(rawFailures)?rawFailures.slice(0,512).map(f=>f&&typeof f==="object"?(f as Record<string,unknown>).httpStatus:undefined).filter((n):n is number=>typeof n==="number"&&Number.isInteger(n)&&n>=100&&n<=599):[];
  return {ok,status:typeof x.status==="string"&&knownStates.has(x.status)?x.status:null,
    errorCode:ok?null:safeProviderCode(x.errorCode),
    httpStatus:typeof x.httpStatus==="number"&&Number.isInteger(x.httpStatus)&&x.httpStatus>=100&&x.httpStatus<=599?x.httpStatus:null,
    serverFailure:statuses.some(n=>n>=500),
  };
}
