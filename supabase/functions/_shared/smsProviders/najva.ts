// Najva SMS API, https://developers.najva.com/ . Server-side only.
// V1 places credentials and request data in the URL: never log or expose URLs.
// This module only builds requests and projects responses, never performs I/O.
// Caller must authorize destinations/operations, enforce quotas/timeouts, bound
// transport responses and never retry an uncertain mutating request blindly.
const ORIGIN = 'https://sms.najva.com';
type Connection = {api_key?:string;username?:string;password?:string;token?:string;line_number?:string};
type Input = Record<string,unknown>;
type Result = {ok:boolean;status:string;entries?:unknown;code?:string;messageId?:string};
type RequestSpec = {url:string;init:RequestInit};

const aliases: Record<string,string> = {
  v2_group:'group',v2_p2p:'p2p',v2_status:'status',group_send:'group',send_group:'group',
  send_p2p:'p2p',delivery_status:'delivery',countoutbox:'count_outbox',countinbox:'count_inbox',
  statuslocalmessageid:'status_local',selectoutbox_count:'count_outbox',count_receive:'count_inbox',
};
const operations = new Set(['health','balance','send','pattern','delivery','group','p2p','status','count_outbox','count_inbox','select','status_local']);
const canonical = (operation:string) => Object.prototype.hasOwnProperty.call(aliases,operation) ? aliases[operation] : operation;
const invalid = (field:string):never => {throw new Error('Najva invalid '+field);};
const isRecord = (x:unknown):x is Input => !!x && typeof x==='object' && !Array.isArray(x);
const bytes = (s:string) => new TextEncoder().encode(s).length;
function string(value:unknown, field:string, max:number):string {
  if(typeof value !== 'string' || value.length===0 || bytes(value)>max || value.includes('\0')) return invalid(field);
  return value;
}
function keys(input:Input, allowed:string[]) {
  if(!isRecord(input)||Object.keys(input).some(k=>!allowed.includes(k))) invalid('input fields');
}
function alternative(input:Input,...names:string[]):unknown {
  const values=names.filter(name=>input[name]!==undefined);
  if(values.length!==1) invalid(names[0]);
  return input[values[0]];
}
function phone(value:unknown):string {
  const n=string(value,'receiver',16);
  if(/^09[0-9]{9}$/.test(n)) return n;
  if(/^\+989[0-9]{9}$/.test(n)) return '0'+n.slice(3);
  return invalid('receiver');
}
function line(value:unknown):string {
  const n=string(value,'sender',32);
  if(!/^\+?[0-9]{3,30}$/.test(n)) return invalid('sender');
  return n;
}
function tokenFor(connection:Connection):string {
  const key=string(connection.api_key || connection.token,'credential',512);
  // One unreserved path segment (also used for Bearer auth); no whitespace,
  // encoded separators, dot-only path segments, or userinfo delimiters.
  if(!/^[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,511}$/.test(key)) return invalid('credential');
  return key;
}
function uint(value:unknown, max:bigint=18446744073709551615n, allowZero=false):string|undefined {
  const s=typeof value==='number' && Number.isSafeInteger(value) ? String(value) : typeof value==='string' ? value : '';
  if(!/^(0|[1-9][0-9]{0,19})$/.test(s)||(!allowZero&&s==='0')||BigInt(s)>max) return undefined;
  return s;
}
function integer(value:unknown,field:string,max:number):number {
  const s=uint(value,BigInt(max),true);
  if(s===undefined) return invalid(field);
  return Number(s);
}
function list(value:unknown,limit:number,field:string,convert:(entry:unknown)=>string):string[] {
  const arr=Array.isArray(value)?value:[value];
  if(!arr.length||arr.length>limit) return invalid(field);
  const items=arr.map(convert);
  if(new Set(items).size!==items.length) return invalid(field+' duplicates');
  return items;
}
function idList(input:Input,limit:number,local=false):string[] {
  const names=local?['localids','localid']:['messageids','messageid','messageId'];
  keys(input,names);
  return list(alternative(input,...names),limit,names[0],value=>uint(value) || invalid(names[0]));
}
function smsText(v:unknown) {return string(v,'message',4096);}
function sender(connection:Connection,input:Input,required:boolean):string|undefined {
  const selected=input.sender??connection.line_number;
  if(selected===undefined||selected==='') return required?invalid('sender'):undefined;
  return line(selected);
}
function request(path:string,method:'GET'|'POST',query?:Record<string,string>,payload?:unknown,credential?:string):RequestSpec {
  const url=new URL(path,ORIGIN);
  if(url.origin!==ORIGIN) return invalid('origin');
  if(query) for(const [k,v] of Object.entries(query)) url.searchParams.set(k,v);
  const headers:Record<string,string>={Accept:'application/json'};
  if(credential) headers.Authorization='Bearer '+credential;
  if(payload!==undefined) headers['Content-Type']='application/json';
  return {url:url.href,init:{method,headers,redirect:'error',cache:'no-store',...(payload!==undefined?{body:JSON.stringify(payload)}:{})}};
}
export function buildNajvaRequest(connection:Connection,operation:string,input:Input):RequestSpec {
  const op=canonical(operation);
  if(!operations.has(op)) return invalid('operation');
  if(op==='health') {keys(input,[]);return request('/health','GET');}
  const key=tokenFor(connection);
  const v1='/v1/'+encodeURIComponent(key);
  if(op==='balance'){keys(input,[]);return request(v1+'/balance.json','GET');}
  if(op==='send'){
    keys(input,['recipient','receptor','phone','message','sender','localid']);
    const receptor=phone(alternative(input,'recipient','receptor','phone'));
    const query:Record<string,string>={receptor,message:smsText(input.message)};
    const from=sender(connection,input,false);if(from)query.sender=from;
    if(input.localid!==undefined) query.localid=uint(input.localid)||invalid('localid');
    return request(v1+'/sms/send.json','POST',query);
  }
  if(op==='pattern'){
    keys(input,['recipient','receptor','phone','template','token','token2','token3','token10','token20','sender']);
    const template=string(input.template,'template',100);
    if(!/^[A-Za-z0-9_-]+$/.test(template)) return invalid('template');
    const query:Record<string,string>={receptor:phone(alternative(input,'recipient','receptor','phone')),template};
    const from=sender(connection,input,true); if(from) query.sender=from;
    for(const [name,maxSpaces] of [['token',0],['token2',0],['token3',0],['token10',4],['token20',8]] as const) {
      if(input[name]===undefined)continue;
      const t=string(input[name],name,100);
      if((t.match(/\s/g)?.length||0)>maxSpaces) return invalid(name);
      query[name]=t;
    }
    if(!query.token) return invalid('token');
    return request(v1+'/verify/lookup.json','POST',query);
  }
  if(op==='group'){
    keys(input,['receivers','message','sender']);
    if(!Array.isArray(input.receivers))return invalid('receivers');
    const receivers=list(input.receivers,200,'receivers',phone);
    return request('/v2/sms/send','POST',undefined,{sender:sender(connection,input,true),message:smsText(input.message),receivers},key);
  }
  if(op==='p2p'){
    keys(input,['messages','sender']);
    const values=input.messages;
    if(!Array.isArray(values)||!values.length||values.length>200)return invalid('messages');
    const messages=values.map(entry=>{
      if(!isRecord(entry))return invalid('messages');
      keys(entry,['receiver','message']);
      return {receiver:phone(entry.receiver),message:smsText(entry.message)};
    });
    if(new Set(messages.map(x=>x.receiver)).size!==messages.length) return invalid('receiver duplicates');
    return request('/v2/sms/send-p2p','POST',undefined,{sender:sender(connection,input,true),messages},key);
  }
  if(op==='status'){
    // Document schema uses decimal strings; don't coerce unsafe integers.
    return request('/v2/sms/status','POST',undefined,{messageids:idList(input,1000)},key);
  }
  if(op==='delivery'||op==='select'||op==='status_local'){
    const endpoint=op==='delivery'?'status':op==='select'?'select':'statuslocalmessageid';
    return request(v1+'/sms/'+endpoint+'.json','GET',{[op==='status_local'?'localid':'messageid']:idList(input,500,op==='status_local').join(',')});
  }
  if(op==='count_outbox'||op==='count_inbox'){
    keys(input,op==='count_outbox'?['startdate','enddate','status']:['startdate','enddate','isread','linenumber']);
    const maxUnix=4102444800;
    const start=integer(input.startdate,'startdate',maxUnix);
    const query:Record<string,string>={startdate:String(start)};
    if(input.enddate!==undefined){const end=integer(input.enddate,'enddate',maxUnix);if(end<start||end-start>60*86400)return invalid('enddate');query.enddate=String(end);}
    if(op==='count_outbox'){
      if(input.status!==undefined){const s=integer(input.status,'status',14);if(![1,2,4,6,10,11,14].includes(s))return invalid('status');query.status=String(s);}
    }else{
      query.isread=String(integer(input.isread,'isread',1));
      if(input.linenumber!==undefined)query.linenumber=line(input.linenumber);
    }
    return request(v1+'/sms/'+(op==='count_outbox'?'countoutbox':'countinbox')+'.json','GET',query);
  }
  return invalid('operation');
}
const mutating = new Set(['send','pattern','group','p2p']);
function providerStatus(n:number):string {
  switch(n){
    case 1:return 'queued';case 2:return 'scheduled';case 4:return 'carrier';
    case 10:return 'delivered';case 11:return 'failed';case 13:return 'cancelled';
    case 14:return 'blocked';case 0:return 'invalid_receiver';case 15:return 'duplicate';
    default:return 'unknown';
  }
}
function malformed(op:string):Result {return {ok:false,status:mutating.has(op)?'unknown':'failed',code:'NAJVA_INVALID_RESPONSE'};}
function entriesOf(value:unknown):Input[]|undefined {
  if(isRecord(value))return [value];
  if(!Array.isArray(value)||!value.length||value.length>1000||!value.every(isRecord))return undefined;
  return value;
}
function decimalCount(value:unknown):string|undefined {return uint(value,9223372036854775807n,true);}
export function parseNajvaResult(operation:string,status:number,body:unknown):Result {
  const op=canonical(operation);
  if(!operations.has(op))return {ok:false,status:'failed',code:'NAJVA_UNSUPPORTED_OPERATION'};
  if(op==='health'){
    return status===200?{ok:true,status:'reachable'}:{ok:false,status:'unavailable',code:'NAJVA_HEALTH_'+(Number.isInteger(status)&&status>=100&&status<=599?status:'UNKNOWN')};
  }
  if(!Number.isInteger(status)||status<100||status>=500||status===429)return {ok:false,status:mutating.has(op)?'unknown':'failed',code:'NAJVA_TRANSPORT'};
  const envelope=isRecord(body)&&isRecord(body.return)?body.return:undefined;
  const providerCode=envelope?uint(envelope.status,999n,true):undefined;
  // Accept only documented success envelope; no provider free-text error is returned.
  if(status!==200||providerCode!=='200'){
    if(providerCode&&providerCode!=='200'&&Number(providerCode)===status) return {ok:false,status:'rejected',code:'NAJVA_'+providerCode};
    return malformed(op);
  }
  if(!isRecord(body))return malformed(op);
  if(op==='balance'||op==='count_outbox'||op==='count_inbox'){
    const rows=entriesOf(body.entries);if(!rows||rows.length!==1)return malformed(op);
    const row=rows[0];
    const fields=op==='balance'?['balance']:op==='count_outbox'?['sumcount','sumpart','cost']:['sumcount'];
    const projected:Record<string,string>={};
    for(const field of fields){const value=decimalCount(row[field]);if(value===undefined)return malformed(op);projected[field]=value;}
    return {ok:true,status:'ok',entries:projected};
  }
  const rows=entriesOf(body.entries);if(!rows)return malformed(op);
  const projected:Array<{messageId?:string;localId?:string;providerStatus:number;status:string}>=[];
  for(const row of rows){
    const statusValue=uint(row.status,999n,true);
    if(statusValue===undefined)return malformed(op);
    const provider=Number(statusValue);
    const messageId=uint(row.messageid);
    const localId=uint(row.localid);
    const rejected=provider===0||provider===15;
    if(!messageId&&!rejected)return malformed(op);
    if(op==='status_local'&&!localId)return malformed(op);
    projected.push({...(messageId?{messageId}:{}),...(localId?{localId}:{}),providerStatus:provider,status:providerStatus(provider)});
  }
  if(mutating.has(op)){
    if((op==='send'||op==='pattern')&&projected.length!==1)return malformed(op);
    const accepted=projected.filter(row=>[1,2,4,10].includes(row.providerStatus)&&row.messageId).length;
    const uncertain=projected.some(row=>row.status==='unknown');
    const state=uncertain?'unknown':accepted===projected.length?'accepted':accepted>0?'partial':'rejected';
    return {ok:state==='accepted',status:state,entries:projected,...(projected.length===1&&projected[0].messageId?{messageId:projected[0].messageId}:{})};
  }
  const allDelivered=projected.every(row=>row.status==='delivered');
  const same=projected.every(row=>row.status===projected[0].status);
  return {ok:true,status:allDelivered?'delivered':same?projected[0].status:'mixed',entries:projected,...(projected.length===1&&projected[0].messageId?{messageId:projected[0].messageId}:{})};
}
