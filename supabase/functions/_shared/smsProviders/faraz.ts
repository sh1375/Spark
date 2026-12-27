// Authoritative contract: https://docs.farazsms.com/openapi.json
// Pure fixed-route adapter. No transport, payment, logging or automatic retries.
export type FarazConnection={api_key?:string;username?:string;password?:string;token?:string;line_number?:string};
export type FarazResult={ok:boolean;status:string;entries?:unknown;code?:string;messageId?:string};
const BASE="https://api.iranpayamak.com/ws/v1/";
const MAX_RECIPIENTS=100, MAX_PEERS=20, MAX_PAGE=10000, MAX_LIMIT=100;
const operations:Record<string,string>=Object.freeze({
  profile:"profile",balance:"balance",simple:"simple",sendSimple:"simple",send_simple:"simple",
  pattern:"pattern",sendPattern:"pattern",send_pattern:"pattern",
  peerToPeer:"peerToPeer",peer_to_peer:"peerToPeer",p2p:"peerToPeer",
  deliveryList:"deliveryList",delivery_list:"deliveryList",sendRequests:"deliveryList",
  delivery:"delivery",deliveryDetail:"delivery",delivery_detail:"delivery",sendRequest:"delivery",
  deliveryItems:"deliveryItems",delivery_items:"deliveryItems",sendRequestItems:"deliveryItems",
  patterns:"patterns",listPatterns:"patterns",list_patterns:"patterns",patternDetail:"patternDetail",pattern_detail:"patternDetail",
  voiceOtp:"voiceOtp",voice_otp:"voiceOtp",sendVoiceOtp:"voiceOtp",
  voiceOtpStatus:"voiceOtpStatus",voice_otp_status:"voiceOtpStatus",
});
const sends=new Set(["simple","pattern","peerToPeer","voiceOtp"]);
const requestStates=new Set(["init","pending-approval","insufficient-balance","cancelled","rejected","in-queue","sent"]);
const deliveryStates=new Set(["not-started","in-queue","sent","delivered","send-failure","delivery-failure","delivery-undetermined","system-error","blacklist"]);
const voiceStates=new Set(["pending","sending","sent","unknown","failed"]);
const voiceResults=new Set(["answered","busy","no_answer","congestion","blacklist","restricted","unresolved"]);
const patternStates=new Set(["pending","active","rejected"]);
const knownTypes=new Set(["simple","simple-file","keyword","keywords","peer-to-peer","peer-to-peer-file","bank","bulk","sample","pattern","voice","postal-code"]);
const identifier=/^[A-Za-z0-9._:-]{1,128}$/;
const variable=/^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const uuidLike=/^[A-Za-z0-9._:-]{8,128}$/;
const badKey=new Set(["__proto__","constructor","prototype"]);
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
function invalid():never{throw new Error("FARAZ_INVALID_INPUT");}
function operationName(operation:string):string{
  if(typeof operation!=="string"||!Object.hasOwn(operations,operation))throw new Error("FARAZ_OPERATION_UNSUPPORTED");
  return operations[operation];
}
const only=(v:Record<string,unknown>,allowed:readonly string[])=>{if(Object.keys(v).some(k=>!allowed.includes(k)))invalid();};
const safeText=(v:unknown,min:number,max:number):v is string=>typeof v==="string"&&v.length>=min&&v.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v);
function key(v:unknown):v is string{return typeof v==="string"&&v.length>0&&v.length<=4096&&/^[!-~]+$/.test(v);}
function decimalId(v:unknown):string|null{
  if(typeof v==="number")return Number.isSafeInteger(v)&&v>0?String(v):null;
  return typeof v==="string"&&/^[1-9]\d{0,31}$/.test(v)?v:null;
}
function checkedId(v:unknown):string{const id=decimalId(v);if(!id)invalid();return id;}
function digits(v:string){return v.replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632));}
function phone(v:unknown):string|null{
  if(typeof v!=="string")return null;
  let n=digits(v.trim());
  if(/^\+?989\d{9}$/.test(n))n="0"+n.replace(/^\+?98/,"");
  return /^09\d{9}$/.test(n)?n:null;
}
function recipients(v:Record<string,unknown>):string[]{
  if(("recipient" in v)===("recipients" in v))invalid();
  const raw="recipient" in v?[v.recipient]:v.recipients;
  if(!Array.isArray(raw)||!raw.length||raw.length>MAX_RECIPIENTS)invalid();
  const out=raw.map(phone);
  if(out.some(p=>!p)||new Set(out).size!==out.length)invalid();
  return out as string[];
}
function line(connection:FarazConnection,input:Record<string,unknown>){
  const n=input.line_number??connection.line_number;
  if(typeof n!=="string"||!/^\d{1,32}$/.test(n))invalid();
  return n;
}
function messageText(v:unknown):string{if(!safeText(v,1,4000)||!v.trim())invalid();return v;}
function numberFormat(v:unknown):"english"|"persian"{
  if(v===undefined)return "english";
  if(v!=="english"&&v!=="persian")invalid();
  return v;
}
// The API documents a future Tehran local time. No browser timezone is inferred.
function schedule(v:unknown):string|null{
  if(v===undefined||v===null||v==="")return null;
  if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}$/.test(v))invalid();
  const canonical=v.replace("T"," ");
  const [y,mo,d,h,m,s]=canonical.split(/[- :]/).map(Number);
  const x=new Date(Date.UTC(y,mo-1,d,h,m,s));
  if(y<2020||x.getUTCFullYear()!==y||x.getUTCMonth()!==mo-1||x.getUTCDate()!==d||x.getUTCHours()!==h||x.getUTCMinutes()!==m||x.getUTCSeconds()!==s)invalid();
  const now=new Intl.DateTimeFormat("en-CA",{timeZone:"Asia/Tehran",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(new Date());
  const part=(name:string)=>now.find(p=>p.type===name)?.value??"";
  if(canonical<=part("year")+"-"+part("month")+"-"+part("day")+" "+part("hour")+":"+part("minute")+":"+part("second"))invalid();
  return canonical;
}
function attrs(v:unknown):Record<string,string>{
  // Faraz's pattern schema describes an array while its own example uses a
  // name/value object. Only explicit, bounded scalar mappings are allowed.
  if(!object(v)||Object.keys(v).length>20)invalid();
  const out:Record<string,string>=Object.create(null);
  for(const [k,val] of Object.entries(v)){
    if(!variable.test(k)||badKey.has(k)||!safeText(val,0,500))invalid();
    out[k]=val;
  }
  return out;
}
function pageNum(v:unknown,def:number,max:number):number{
  if(v===undefined)return def;
  if(typeof v==="string"&&/^[1-9]\d{0,5}$/.test(v))v=Number(v);
  if(typeof v!=="number"||!Number.isInteger(v)||v<1||v>max)invalid();
  return v;
}
function pageQuery(input:Record<string,unknown>,allowedStatus?:Set<string>,allowType=false):URLSearchParams{
  const query=new URLSearchParams({page:String(pageNum(input.page,1,MAX_PAGE)),limit:String(pageNum(input.limit,20,MAX_LIMIT))});
  if(input.status!==undefined){
    if(typeof input.status!=="string"||!allowedStatus?.has(input.status))invalid();
    query.set("status",input.status);
  }
  if(allowType&&input.type!==undefined){if(typeof input.type!=="string"||!knownTypes.has(input.type))invalid();query.set("type",input.type);}
  if(allowType&&input.line_id!==undefined)query.set("line_id",checkedId(input.line_id));
  return query;
}
type Entry={id?:string;provider_status?:string;status?:string;[key:string]:unknown};
function getId(input:Record<string,unknown>){
  const names=["message_id","send_request_id","id"].filter(k=>Object.hasOwn(input,k));
  if(names.length!==1)invalid();
  return checkedId(input[names[0]]);
}

export function buildFarazRequest(connection:FarazConnection,operation:string,input:Record<string,unknown>):{url:string;init:RequestInit}{
  const op=operationName(operation);
  if(!object(input)||!object(connection))invalid();
  const headers:Record<string,string>={"Accept":"application/json"};
  // Bearer is documented only on the two voice OTP operations within this allowlist.
  // Standard SMS and reporting always require the web-service key.
  if(key(connection.api_key))headers["Api-Key"]=connection.api_key;
  else if((op==="voiceOtp"||op==="voiceOtpStatus")&&key(connection.token))headers.Authorization="Bearer "+connection.token;
  else throw new Error("FARAZ_CREDENTIAL_REQUIRED");
  let endpoint="",method="GET",body:Record<string,unknown>|undefined,query:URLSearchParams|undefined;
  const sendKeys=["line_number","number_format","schedule","idempotency_key"];
  if(sends.has(op)){
    if(typeof input.idempotency_key!=="string"||!uuidLike.test(input.idempotency_key))invalid();
    headers["Idempotency-Key"]=input.idempotency_key;
    headers["Content-Type"]="application/json";method="POST";
  }
  switch(op){
    case "profile":only(input,[]);endpoint="account/profile";break;
    case "balance":only(input,[]);endpoint="account/balance";break;
    case "simple":{
      only(input,[...sendKeys,"text","recipient","recipients"]);endpoint="sms/simple";
      body={text:messageText(input.text),recipients:recipients(input),line_number:line(connection,input),number_format:numberFormat(input.number_format)};
      const planned=schedule(input.schedule);if(planned)body.schedule=planned;break;
    }
    case "pattern":{
      only(input,[...sendKeys,"recipient","code","attributes"]);endpoint="sms/pattern";
      const r=phone(input.recipient);
      if(!r||typeof input.code!=="string"||!identifier.test(input.code)||schedule(input.schedule)!==null)invalid();
      // Scheduled patterns may be unsupported per docs, so reject non-null schedules.
      body={code:input.code,recipient:r,attributes:attrs(input.attributes),line_number:line(connection,input),number_format:numberFormat(input.number_format)};break;
    }
    case "peerToPeer":{
      only(input,[...sendKeys,"peers"]);endpoint="sms/peer-to-peer";
      if(!Array.isArray(input.peers)||!input.peers.length||input.peers.length>MAX_PEERS)invalid();
      const peers=input.peers.map(p=>{
        if(!object(p))invalid();only(p,["text","recipient","recipients"]);return {text:messageText(p.text),recipients:recipients(p)};
      });
      if(peers.reduce((n,p)=>n+p.recipients.length,0)>MAX_RECIPIENTS)invalid();
      body={peers,line_number:line(connection,input),number_format:numberFormat(input.number_format)};
      const planned=schedule(input.schedule);if(planned)body.schedule=planned;break;
    }
    case "voiceOtp":{
      only(input,["recipient","code","idempotency_key"]);endpoint="voice-otp/send";
      const r=phone(input.recipient),c=input.code;
      // OTP is generated and verified locally by Spark. Do not request provider-generated codes.
      if(!r||typeof c!=="string"||!/^[1-9]\d{3,7}$/.test(c))invalid();
      body={recipient:r,code:c};break;
    }
    case "deliveryList":
      only(input,["page","limit","status","line_id","type"]);endpoint="send_request";query=pageQuery(input,requestStates,true);break;
    case "delivery":
      only(input,["message_id","send_request_id","id"]);endpoint="send_request/"+getId(input);break;
    case "deliveryItems":
      only(input,["message_id","send_request_id","id","page","limit","status"]);endpoint="send_request/"+getId(input)+"/items";query=pageQuery(input,deliveryStates);break;
    case "patterns":only(input,[]);endpoint="patterns";break;
    case "patternDetail":
      only(input,["code"]);if(typeof input.code!=="string"||!identifier.test(input.code)||input.code==="."||input.code==="..")invalid();
      endpoint="patterns/"+encodeURIComponent(input.code);break;
    case "voiceOtpStatus":
      only(input,["message_id","id","send_request_id"]);endpoint="voice-otp/"+getId(input);break;
    default:throw new Error("FARAZ_OPERATION_UNSUPPORTED");
  }
  const url=BASE+endpoint+(query?"?"+query.toString():"");
  const init:RequestInit={method,headers,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)};
  if(body)init.body=JSON.stringify(body);
  return {url,init};
}

function failure(op:string,httpStatus:number,body:unknown):FarazResult{
  const data=object(body)&&object(body.data)?body.data:null;
  const reason=data?.reason;
  const known:Record<string,string>={insufficient_balance:"INSUFFICIENT_BALANCE",duplicate_in_progress:"DUPLICATE_IN_PROGRESS",rate_limited:"RATE_LIMITED",provider_unavailable:"PROVIDER_UNAVAILABLE",queue_unavailable:"QUEUE_UNAVAILABLE"};
  const byStatus:Record<number,string>={400:"INVALID_OR_REJECTED",401:"UNAUTHORIZED",403:"FORBIDDEN",404:"NOT_FOUND",409:"DUPLICATE_IN_PROGRESS",422:"INVALID",429:"RATE_LIMITED"};
  const transportUnknown=!Number.isInteger(httpStatus)||httpStatus<100||httpStatus===408||httpStatus>=500;
  const code=typeof reason==="string"&&Object.hasOwn(known,reason)?known[reason]:byStatus[httpStatus]??(transportUnknown?"PROVIDER_UNAVAILABLE":"PROVIDER_ERROR");
  const uncertain=sends.has(op)&&(httpStatus===409||transportUnknown||code==="DUPLICATE_IN_PROGRESS");
  return {ok:false,status:uncertain?"uncertain":"error",code};
}
const malformed=(op:string):FarazResult=>({ok:false,status:sends.has(op)?"uncertain":"error",code:"INVALID_PROVIDER_RESPONSE"});
function nonnegative(v:unknown):number|null{
  if(typeof v==="string"&&/^(0|[1-9]\d{0,15})$/.test(v))v=Number(v);
  return typeof v==="number"&&Number.isSafeInteger(v)&&v>=0?v:null;
}
function date(v:unknown):string|null{
  if(typeof v!=="string"||v.length>40||!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})?$/.test(v))return null;
  return v;
}
function sentEntry(v:unknown):Entry|null{
  if(!object(v))return null;
  const id=decimalId(v.id),status=v.status;
  if(!id||typeof status!=="string"||!requestStates.has(status))return null;
  const accepted=!["insufficient-balance","cancelled","rejected"].includes(status);
  return {id,status:accepted?"accepted":"error",provider_status:status,ok:accepted,...(!accepted?{code:status==="insufficient-balance"?"INSUFFICIENT_BALANCE":status==="cancelled"?"CANCELLED":"REJECTED"}:{})};
}
function requestEntry(v:unknown):Entry|null{
  if(!object(v))return null;
  const id=decimalId(v.id),status=v.status;
  if(!id||typeof status!=="string"||!requestStates.has(status))return null;
  const type=typeof v.type==="string"&&knownTypes.has(v.type)?v.type:"unknown";
  const line_id=object(v.line)?decimalId(v.line.id):null;
  return {id,provider_status:status,status,type,...(line_id?{line_id}:{}),schedule:date(v.schedule),created_at:date(v.created_at),reviewed_at:date(v.reviewed_at)};
}
function itemEntry(v:unknown):Entry|null{
  if(!object(v))return null;
  const id=decimalId(v.id),request_id=decimalId(v.request_id),status=v.status;
  if(!id||!request_id||typeof status!=="string"||!deliveryStates.has(status))return null;
  const p=phone(v.destination);
  return {id,request_id,status,delivered:status==="delivered",...(p?{destination_masked:"*******"+p.slice(-4)}:{}),pages:nonnegative(v.pages),is_resendable:v.is_resendable===true,created_at:date(v.created_at),updated_at:date(v.updated_at)};
}
function patternEntry(v:unknown):Entry|null{
  if(!object(v))return null;
  const id=decimalId(v.id),status=v.status;
  if(!id||typeof status!=="string"||!patternStates.has(status)||typeof v.code!=="string"||!identifier.test(v.code)||v.code==="."||v.code==="..")return null;
  const data:Entry={id,code:v.code,status};
  if(typeof v.category==="number"&&[0,1,2,3,255].includes(v.category))data.category=v.category;
  if(typeof v.is_advertising==="boolean")data.is_advertising=v.is_advertising;
  if(v.attributes!==undefined&&v.attributes!==null){
    if(!Array.isArray(v.attributes)||v.attributes.length>20)return null;
    const variables=v.attributes.map(a=>{
      if(!object(a)||typeof a.var!=="string"||!variable.test(a.var)||badKey.has(a.var)||typeof a.type!=="string"||!["int","str","date"].includes(a.type))return null;
      const length=nonnegative(a.length);
      return {var:a.var,type:a.type,...(length!==null&&length<=500?{length}:{})};
    });
    if(variables.some(a=>a===null)||new Set(variables.map(a=>a?.var)).size!==variables.length)return null;
    data.attributes=variables;
  }
  return data;
}
function paged(v:unknown,project:(v:unknown)=>Entry|null):Record<string,unknown>|null{
  if(!object(v)||!Array.isArray(v.data)||v.data.length>MAX_LIMIT)return null;
  const page=nonnegative(v.current_page),per_page=nonnegative(v.per_page),total=nonnegative(v.total),last_page=nonnegative(v.last_page);
  if(page===null||page<1||per_page===null||per_page<1||per_page>MAX_LIMIT)return null;
  const data=v.data.map(project);
  if(data.some(r=>r===null))return null;
  return {current_page:page,per_page,...(total!==null?{total}:{}),...(last_page!==null?{last_page}:{}),data};
}
export function parseFarazResult(operation:string,httpStatus:number,body:unknown):FarazResult{
  let op:string;try{op=operationName(operation);}catch{return {ok:false,status:"error",code:"FARAZ_OPERATION_UNSUPPORTED"};}
  if(!Number.isInteger(httpStatus)||httpStatus<200||httpStatus>=300)return failure(op,httpStatus,body);
  if(!object(body)||body.status!=="success")return object(body)&&body.status==="error"?failure(op,httpStatus,body):malformed(op);
  const v=body.data;
  if(op==="simple"||op==="pattern"){
    const e=sentEntry(v);if(!e)return malformed(op);
    // Sent at request level is never proof of delivery.
    const result:FarazResult={ok:e.ok===true,status:String(e.status),messageId:e.id,entries:e};
    if(e.ok!==true)result.code=String(e.code);
    if(op==="pattern"&&Array.isArray(body.warnings)&&body.warnings.some(w=>object(w)&&w.code==="service_pattern_on_non_service_line"))result.entries={...e,warnings:["SERVICE_PATTERN_ON_NON_SERVICE_LINE"]};
    return result;
  }
  if(op==="peerToPeer"){
    if(!Array.isArray(v)||!v.length||v.length>MAX_PEERS)return malformed(op);
    const entries=v.map((r,index)=>{
      if(typeof r==="string")return {index,ok:false,status:"error",code:"PEER_REJECTED"};
      const parsed=sentEntry(r);return parsed?{index,...parsed}:{index,ok:false,status:"uncertain",code:"INVALID_PROVIDER_RESPONSE"};
    });
    const successful=entries.filter(e=>e.ok===true).length;
    const uncertain=entries.some(e=>e.status==="uncertain");
    return {ok:successful===entries.length,status:successful===entries.length?"accepted":successful>0?"partial":uncertain?"uncertain":"error",entries,...(successful!==entries.length?{code:successful>0?"PARTIAL_ACCEPTANCE":uncertain?"INVALID_PROVIDER_RESPONSE":"PEER_REJECTED"}:{})};
  }
  if(op==="voiceOtp"){
    if(!object(v)||v.status!=="pending")return malformed(op);
    const id=decimalId(v.id);if(!id)return malformed(op);
    // Do not surface or log OTP code, recipient or provider message fields.
    return {ok:true,status:"accepted",messageId:id,entries:{id,provider_status:"pending",price_toman:nonnegative(v.price_toman),code_length:nonnegative(v.code_length)}};
  }
  if(op==="voiceOtpStatus"){
    if(!object(v)||typeof v.status!=="string"||!voiceStates.has(v.status))return malformed(op);
    const id=decimalId(v.id);if(!id)return malformed(op);
    return {ok:true,status:v.status,messageId:id,entries:{id,status:v.status,call_result:typeof v.call_result==="string"&&voiceResults.has(v.call_result)?v.call_result:null,call_duration_seconds:nonnegative(v.call_duration_seconds),price_toman:nonnegative(v.price_toman),refunded:v.refunded===true,created_at:date(v.created_at),sent_at:date(v.sent_at),finalized_at:date(v.finalized_at)}};
  }
  if(op==="profile"){
    if(!object(v)||typeof v.verified!=="boolean"||typeof v.blocked!=="boolean")return malformed(op);
    const plan=object(v.plan)?decimalId(v.plan.id):null;
    return {ok:true,status:"success",entries:{verified:v.verified,blocked:v.blocked,...(plan?{plan_id:plan,plan_expiry:object(v.plan)?date(v.plan.expiryDate):null}:{})}};
  }
  if(op==="balance"){
    if(!object(v))return malformed(op);
    const balanceAmount=nonnegative(v.balanceAmount),balanceCount=nonnegative(v.balanceCount);
    if(balanceAmount===null||balanceCount===null)return malformed(op);
    const details=Array.isArray(v.details)&&v.details.length<=100?v.details.map(d=>{
      if(!object(d))return null;const count=nonnegative(d.count),rate=nonnegative(d.rate),amount=nonnegative(d.amount);
      return count===null||rate===null||amount===null?null:{count,rate,amount};
    }):[];
    if(details.some(d=>d===null))return malformed(op);
    return {ok:true,status:"success",entries:{balanceAmount,balanceCount,details}};
  }
  if(op==="delivery"){
    if(!object(v))return malformed(op);
    const e=requestEntry(v.sendRequest);if(!e)return malformed(op);
    return {ok:true,status:String(e.status),messageId:e.id,entries:e};
  }
  if(op==="deliveryList"||op==="deliveryItems"||op==="patterns"){
    const result=paged(v,op==="deliveryList"?requestEntry:op==="deliveryItems"?itemEntry:patternEntry);
    return result?{ok:true,status:"success",entries:result}:malformed(op);
  }
  if(op==="patternDetail"){
    const result=patternEntry(v);return result?{ok:true,status:"success",entries:result}:malformed(op);
  }
  return malformed(op);
}
