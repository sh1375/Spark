// MeliPayamak public HTTPS REST contracts. This module only builds requests and
// parses responses; it never sends, retries, logs or exposes provider credentials.
// Source: https://www.melipayamak.com/api/ (operation-specific public examples).
// SOAP, voice, inbox, reseller, number-bank and other methods are deliberately
// outside this allowlist until their secure contract and authorization are reviewed.

type MeliConnection = {
  api_key?: string; username?: string; password?: string; token?: string; line_number?: string;
};
type MeliResult = {
  ok:boolean; status:string; entries?:unknown; code?:string; messageId?:string;
};
type Data = Record<string, unknown>;
const ORIGIN = 'https://rest.payamak-panel.com';
const PATHS = {
  balance: '/api/SendSMS/GetCredit',
  price: '/api/SendSMS/GetBasePrice',
  send: '/api/SendSMS/SendSMS',
  group_send: '/api/SendSMS/SendSMS',
  send_multiple: '/api/SendSMS/SendMultipleSMS',
  pattern: '/api/SendSMS/BaseServiceNumber',
  schedule_pattern: '/api/SendSMS/BaseServiceNumberSchedule',
  delivery: '/api/SendSMS/GetDeliveries2',
  smart_send: '/api/SmartSMS/Send',
  smart_multiple: '/api/SmartSMS/SendMultiple',
  smart_delivery: '/api/SmartSMS/GetDeliveries',
  list_patterns: '/api/ShareService/GetBodies',
} as const;
type Operation = keyof typeof PATHS;
const operations = new Set<string>(Object.keys(PATHS));
const MAX_RECIPIENTS=100;
const MAX_RESPONSE_ENTRIES=1000;
const MAX_LONG=9223372036854775807n;
const CONTROL=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function fail(code:string): never { throw new Error(code); }
function plainObject(v:unknown): v is Data {
  if(!v || typeof v!=='object' || Array.isArray(v))return false;
  const proto=Object.getPrototypeOf(v);
  return proto===Object.prototype||proto===null;
}
function exact(input:Data,keys:readonly string[]) {
  if(!plainObject(input)||Object.keys(input).some(k=>!keys.includes(k)))fail('MELI_INPUT_FIELDS');
}
function requiredString(v:unknown,max:number,code:string) {
  if(typeof v!=='string'||!v.trim()||v.length>max||CONTROL.test(v))return fail(code);
  return v;
}
function credential(v:unknown,max:number,code:string) {
  const s=requiredString(v,max,code).trim();
  if(/\s/.test(s))return fail(code);
  return s;
}
function phone(v:unknown):string {
  const s=requiredString(v,20,'MELI_PHONE_INVALID').trim();
  if(!/^(?:0|98|\+98|0098)9\d{9}$/.test(s))return fail('MELI_PHONE_INVALID');
  return '0'+s.slice(-10);
}
function phones(v:unknown):string[] {
  if(!Array.isArray(v)||v.length<1||v.length>MAX_RECIPIENTS)return fail('MELI_RECIPIENT_LIMIT');
  const list=v.map(phone);
  if(new Set(list).size!==list.length)return fail('MELI_DUPLICATE_RECIPIENT');
  return list;
}
function line(v:unknown):string {
  const s=requiredString(v,24,'MELI_SENDER_REQUIRED').trim();
  if(!/^\d{4,20}$/.test(s))return fail('MELI_SENDER_INVALID');
  return s;
}
function sender(c:MeliConnection,v:unknown):string {
  const configured=c.line_number?.trim();
  const actual=line(v??configured);
  if(configured&&actual!==line(configured))return fail('MELI_SENDER_MISMATCH');
  return actual;
}
function message(v:unknown):string {return requiredString(v,1600,'MELI_TEXT_INVALID');}
function amount(v:unknown,max:number,code:string,min=0):number {
  if(typeof v==='number'&&Number.isSafeInteger(v)&&v>=min&&v<=max)return v;
  if(typeof v==='string'&&/^\d{1,10}$/.test(v)){
    const n=Number(v);
    if(Number.isSafeInteger(n)&&n>=min&&n<=max)return n;
  }
  return fail(code);
}
function patternText(v:unknown):string {
  if(!Array.isArray(v)||v.length<1||v.length>20)return fail('MELI_PATTERN_VALUES_INVALID');
  return v.map(item=>{
    const value=requiredString(item,256,'MELI_PATTERN_VALUE_INVALID');
    // Semicolons separate positional template variables in the published API.
    // Reject links/control delimiters instead of altering template content.
    if(/[;\r\n\t]/.test(value)||/https?:\/\/|www\./i.test(value))return fail('MELI_PATTERN_VALUE_INVALID');
    return value;
  }).join(';');
}
function schedule(v:unknown):string {
  if(typeof v!=='string')return fail('MELI_SCHEDULE_INVALID');
  const m=/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})$/.exec(v);
  if(!m)return fail('MELI_SCHEDULE_INVALID');
  const [year,month,day,hour,minute,second]=m.slice(1).map(Number);
  const date=new Date(Date.UTC(year,month-1,day,hour,minute,second));
  if(year<2000||year>2099||date.getUTCFullYear()!==year||date.getUTCMonth()!==month-1||date.getUTCDate()!==day
    ||date.getUTCHours()!==hour||date.getUTCMinutes()!==minute||date.getUTCSeconds()!==second)
    return fail('MELI_SCHEDULE_INVALID');
  if(hour<7||hour>22||(hour===22&&(minute!==0||second!==0)))return fail('MELI_SCHEDULE_WINDOW');
  // Provider documents a local time string with no explicit offset. The caller
  // must establish provider timezone and future intent before submitting it.
  return v.replace(' ','T');
}
function rid(v:unknown,minDigits=6):string|null {
  // Avoid precision loss: refuse unsafe numeric JSON values, never coerce
  // a provider ID through Number. Provider documents a long tracking ID.
  const s=typeof v==='string'?v:typeof v==='number'&&Number.isSafeInteger(v)?String(v):'';
  if(!/^[1-9]\d{0,18}$/.test(s)||s.length<minDigits||BigInt(s)>MAX_LONG)return null;
  return s;
}
function requestedId(v:unknown):string {
  if(typeof v!=='string')return fail('MELI_RECORD_ID_INVALID');
  return rid(v)||fail('MELI_RECORD_ID_INVALID');
}
function requestedIds(v:unknown):string[] {
  if(!Array.isArray(v)||v.length<1||v.length>MAX_RECIPIENTS)return fail('MELI_ID_LIMIT');
  const a=v.map(requestedId);
  if(new Set(a).size!==a.length)return fail('MELI_DUPLICATE_RECORD_ID');
  return a;
}
function smartSenders(c:MeliConnection,input:Data) {
  const from=sender(c,input.from),first=line(input.fromSupportOne),second=line(input.fromSupportTwo);
  if(new Set([from,first,second]).size!==3)return fail('MELI_SMART_SENDER_DUPLICATE');
  return {from,fromSupportOne:first,fromSupportTwo:second};
}
function request(op:Operation,payload:Data,isJson=false):{url:string;init:RequestInit}{
  let body:string;
  if(isJson)body=JSON.stringify(payload);
  else{
    const params=new URLSearchParams();
    for(const [key,value] of Object.entries(payload)){
      // PHP http_build_query examples for Smart arrays use indexed field
      // names (not comma coercion or unindexed duplicate property names).
      if(Array.isArray(value))value.forEach((v,i)=>params.append(key+'['+i+']',String(v)));
      else params.append(key,String(value));
    }
    body=params.toString();
  }
  return {url:ORIGIN+PATHS[op],init:{method:'POST',headers:{'Content-Type':isJson?'application/json; charset=utf-8':'application/x-www-form-urlencoded; charset=utf-8',Accept:'application/json'},body,redirect:'error',cache:'no-store',credentials:'omit'}};
}
export function buildMeliRequest(connection:MeliConnection,operation:string,input:Data):{url:string;init:RequestInit}{
  if(!operations.has(operation))return fail('MELI_OPERATION_UNSUPPORTED');
  const op=operation as Operation;
  // API key belongs in the provider's legacy password field. No fallback to a
  // portal password: this would unexpectedly transmit a different credential.
  const auth={username:credential(connection.username,128,'MELI_USERNAME_REQUIRED'),
    password:credential(connection.api_key,512,'MELI_API_KEY_REQUIRED')};
  switch(op){
    case 'balance':
      exact(input,[]);return request(op,auth);
    case 'price': {
      exact(input,['irancellCount','mtnCount','from','text']);
      const irancellCount=amount(input.irancellCount,MAX_RECIPIENTS,'MELI_COUNT_INVALID');
      const mtnCount=amount(input.mtnCount,MAX_RECIPIENTS,'MELI_COUNT_INVALID');
      if(irancellCount+mtnCount<1||irancellCount+mtnCount>MAX_RECIPIENTS)return fail('MELI_RECIPIENT_LIMIT');
      return request(op,{...auth,irancellCount,mtnCount,from:sender(connection,input.from),text:message(input.text)});
    }
    case 'send':
      exact(input,['to','from','text']);
      return request(op,{...auth,to:phone(input.to),from:sender(connection,input.from),text:message(input.text)});
    case 'group_send':
      exact(input,['to','from','text']);
      // Documented SendSMS form example uses comma-separated destinations.
      return request(op,{...auth,to:phones(input.to).join(','),from:sender(connection,input.from),text:message(input.text)});
    case 'send_multiple': {
      exact(input,['to','from','text']);
      const to=phones(input.to);
      if(!Array.isArray(input.text)||input.text.length!==to.length)return fail('MELI_CORRESPONDING_LENGTH');
      return request(op,{...auth,to,from:sender(connection,input.from),text:input.text.map(message)},true);
    }
    case 'pattern':
    case 'schedule_pattern': {
      exact(input,op==='pattern'?['to','values','bodyId']:['to','values','bodyId','scheduleDate']);
      const data={...auth,to:phone(input.to),text:patternText(input.values),bodyId:amount(input.bodyId,2147483647,'MELI_BODY_ID_INVALID',1)};
      return request(op,op==='pattern'?data:{...data,scheduleDate:schedule(input.scheduleDate)});
    }
    case 'delivery':
      exact(input,['recId']);
      // The updated public REST method uses only recID (capital ID). A locally
      // configured provider is still required; caller must scope authorized IDs.
      return request(op,{recID:requestedId(input.recId)},true);
    case 'smart_send':
      exact(input,['to','text','from','fromSupportOne','fromSupportTwo']);
      return request(op,{...auth,to:phone(input.to),text:message(input.text),...smartSenders(connection,input)});
    case 'smart_multiple': {
      exact(input,['to','text','from','fromSupportOne','fromSupportTwo']);
      const to=phones(input.to);
      if(!Array.isArray(input.text)||input.text.length!==to.length)return fail('MELI_CORRESPONDING_LENGTH');
      return request(op,{...auth,to,text:input.text.map(message),...smartSenders(connection,input)});
    }
    case 'smart_delivery':
      exact(input,['ids']);return request(op,{...auth,Ids:requestedIds(input.ids)});
    case 'list_patterns': {
      exact(input,['keyword','status']);
      const status=input.status??-1;
      if(typeof status!=='number'||![-1,0,1,2,3,4,6].includes(status))return fail('MELI_PATTERN_STATUS_INVALID');
      let keyword='';
      if(input.keyword!==undefined&&input.keyword!==null){
        if(typeof input.keyword!=='string'||input.keyword.length>128||CONTROL.test(input.keyword))return fail('MELI_PATTERN_KEYWORD_INVALID');
        keyword=input.keyword;
      }
      return request(op,{...auth,keyword,status},true);
    }
  }
}

function scalarCode(value:unknown):string|null{
  const s=typeof value==='number'&&Number.isSafeInteger(value)?String(value):typeof value==='string'?value:'';
  return /^-?\d{1,3}$/.test(s)?s:null;
}
function problem(status:string,code:string):MeliResult{return {ok:false,status,code};}
function providerProblem(value:unknown,retStatus:unknown):MeliResult{
  const code=scalarCode(value);
  return problem('rejected',code!==null?'MELI_PROVIDER_'+code:'MELI_RETSTATUS_'+(scalarCode(retStatus)||'UNKNOWN'));
}
function decimal(value:unknown):string|null{
  const s=typeof value==='string'?value:typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=Number.MAX_SAFE_INTEGER?String(value):'';
  return /^\d{1,19}(?:\.\d{1,6})?$/.test(s)?s:null;
}
function dataObject(body:unknown):Data|null{
  if(typeof body==='string'){
    if(body.length>262144)return null;
    try{body=JSON.parse(body);}catch{return null;}
  }
  return plainObject(body)?body:null;
}
function arrayValue(value:unknown):unknown[]|null{
  if(Array.isArray(value))return value.length>0&&value.length<=MAX_RECIPIENTS?value:null;
  if(typeof value==='string'&&value.length<=4096){
    if(value.startsWith('[')){
      try{const parsed=JSON.parse(value);return Array.isArray(parsed)&&parsed.length>0&&parsed.length<=MAX_RECIPIENTS?parsed:null;}
      catch{return null;}
    }
    // Some historical send responses represent multiple numeric records as a
    // comma/semicolon-separated string. Only entire strictly numeric lists
    // are admissible, never a partial parse or vendor error description.
    if(/^-?\d+(?:[,;]-?\d+)+$/.test(value)){
      const rows=value.split(/[,;]/);
      return rows.length<=MAX_RECIPIENTS?rows:null;
    }
  }
  return null;
}
function deliveryEntry(value:unknown,smart:boolean){
  const code=scalarCode(value);
  if(code===null)return null;
  const status=code==='1'?'delivered':
    ['0','8','200','400'].includes(code)?'pending':
    ['2','3','5','16','35','300','500'].includes(code)?'failed':
    code==='100'||(smart&&code==='-1')?'unknown':null;
  return status?{code:'MELI_DELIVERY_'+code,status}:null;
}
function patternList(obj:Data):MeliResult{
  const meta=plainObject(obj.MyBase)?obj.MyBase:null;
  if(!meta||scalarCode(meta.RetStatus)===null)return problem('invalid_response','MELI_RESPONSE_SCHEMA');
  if(scalarCode(meta.RetStatus)!=='1'||scalarCode(meta.Value)!=='1')return providerProblem(meta.Value,meta.RetStatus);
  if(!Array.isArray(obj.Data)||obj.Data.length>MAX_RESPONSE_ENTRIES)return problem('invalid_response','MELI_RESPONSE_SCHEMA');
  const rows=[];
  const seen=new Set<string>();
  for(const item of obj.Data){
    if(!plainObject(item))return problem('invalid_response','MELI_RESPONSE_SCHEMA');
    const bodyId=rid(item.BodyID,1);
    const bodyStatus=scalarCode(item.BodyStatus);
    if(!bodyId||BigInt(bodyId)>2147483647n||!bodyStatus||!['0','1','2','3','4','6'].includes(bodyStatus)||seen.has(bodyId))
      return problem('invalid_response','MELI_RESPONSE_SCHEMA');
    seen.add(bodyId);
    // Never echo arbitrary template titles/body/descriptions from the provider.
    // Count unique declared placeholders only for bounded text; no PII output.
    const variableCount=typeof item.Body==='string'&&item.Body.length<=8192?
      new Set(item.Body.match(/\{(?:[0-9]|1[0-9])\}/g)||[]).size:null;
    rows.push({bodyId,bodyStatus:Number(bodyStatus),variableCount});
  }
  return {ok:true,status:'ok',entries:rows};
}
function acceptance(op:Operation,value:unknown):MeliResult{
  const multiple=['group_send','send_multiple','smart_multiple'].includes(op);
  const minimum=op==='pattern'||op==='schedule_pattern'?16:6;
  const list=multiple?arrayValue(value):null;
  if(list){
    const rows=list.map(v=>{
      const id=rid(v,minimum);
      if(id)return {status:'accepted',messageId:id};
      const code=scalarCode(v);
      return {status:code!==null&&code!=='1'?'rejected':'unknown',code:code!==null&&code!=='1'?'MELI_PROVIDER_'+code:'MELI_ACCEPTANCE_UNVERIFIED'};
    });
    const good=rows.filter(v=>v.status==='accepted');
    // Do not infer a 1:1 recipient binding from an arbitrary response array.
    const invalid=rows.some(v=>v.status==='unknown');
    const status=good.length===rows.length?'accepted':good.length?'partial':invalid?'unknown':'rejected';
    return {ok:status==='accepted',status,entries:rows,...(status==='accepted'?{}:{code:status==='partial'?'MELI_PARTIAL_ACCEPTANCE':status==='unknown'?'MELI_ACCEPTANCE_UNVERIFIED':'MELI_BATCH_REJECTED'})};
  }
  const id=rid(value,minimum);
  if(id)return {ok:true,status:'accepted',messageId:id};
  const err=scalarCode(value);
  return err!==null&&err!=='1'?providerProblem(value,1):problem('unknown','MELI_ACCEPTANCE_UNVERIFIED');
}
export function parseMeliResult(operation:string,status:number,body:unknown):MeliResult{
  if(!operations.has(operation))return problem('unsupported','MELI_OPERATION_UNSUPPORTED');
  const op=operation as Operation;
  if(!Number.isInteger(status)||status<100||status>599)return problem('http_error','MELI_HTTP_UNKNOWN');
  if(status<200||status>=300)return problem('http_error','MELI_HTTP_'+status);
  const obj=dataObject(body);
  if(!obj)return problem('invalid_response','MELI_RESPONSE_SCHEMA');
  if(op==='list_patterns')return patternList(obj);
  const ret=scalarCode(obj.RetStatus);
  if(ret===null)return problem('invalid_response','MELI_RESPONSE_SCHEMA');
  const value=obj.Value;
  if(ret!=='1')return providerProblem(value,ret);
  if(op==='balance'||op==='price'){
    const n=decimal(value);
    if(n===null)return scalarCode(value)!==null?providerProblem(value,ret):problem('invalid_response','MELI_RESPONSE_SCHEMA');
    // The old GetCredit and newer console describe different balance units.
    return {ok:true,status:'ok',entries:{value:n,unit:op==='price'?'IRR':'provider_balance'}};
  }
  if(op==='delivery'){
    const entry=deliveryEntry(value,false);
    return entry?{ok:true,status:entry.status,entries:[entry]}:scalarCode(value)!==null?providerProblem(value,ret):problem('invalid_response','MELI_RESPONSE_SCHEMA');
  }
  if(op==='smart_delivery'){
    const values=arrayValue(value);
    if(!values)return scalarCode(value)!==null?providerProblem(value,ret):problem('invalid_response','MELI_RESPONSE_SCHEMA');
    const rows=values.map(v=>deliveryEntry(v,true)??{status:'unknown',code:'MELI_DELIVERY_UNVERIFIED'});
    return {ok:rows.every(r=>r.code!=='MELI_DELIVERY_UNVERIFIED'),status:rows.every(r=>r.status==='delivered')?'delivered':rows.every(r=>r.status==='failed')?'failed':rows.every(r=>r.status==='pending')?'pending':rows.every(r=>r.status==='unknown')?'unknown':'partial',entries:rows};
  }
  return acceptance(op,value);
}
