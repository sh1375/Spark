// SMS.ir REST API reference: https://sms.ir/rest-api/
// Server-only adapter; no network activity, credential logging, or automatic retries.
// Caller must authorize the connection, recipients and operations, enforce rate/quota,
// bound response size and reconcile ambiguous sends before retrying.
const ORIGIN='https://api.sms.ir';
type Connection={api_key?:string;username?:string;password?:string;token?:string;line_number?:string};
type Input=Record<string,unknown>;
type Result={ok:boolean;status:string;entries?:unknown;code?:string;messageId?:string};
type RequestSpec={url:string;init:RequestInit};
const aliases:Record<string,string>={test_connection:'health',credit:'balance',bulk:'group',group_send:'group',send_group:'group',likeToLike:'p2p',send_p2p:'p2p',verify:'pattern',status:'delivery',delivery_status:'delivery',line:'lines',template_list:'templates',template_get:'template'};
const operations=new Set(['health','balance','send','group','p2p','pattern','delivery','lines','templates','template','packs','pack','outbox_live','outbox_archive','inbox_live','inbox_archive']);
const mutating=new Set(['send','group','p2p','pattern']);
const canonical=(op:string)=>Object.prototype.hasOwnProperty.call(aliases,op)?aliases[op]:op;
const invalid=(field:string):never=>{throw new Error('SMS.ir invalid '+field);};
const record=(x:unknown):x is Input=>!!x&&typeof x==='object'&&!Array.isArray(x);
const text=(x:unknown,field:string,max:number):string=>{
  if(typeof x!=='string'||!x.trim()||Array.from(x).length>max||x.includes('\0'))return invalid(field);
  return x;
};
function keys(input:Input,allowed:string[]){
  if(!record(input)||Object.keys(input).some(k=>!allowed.includes(k)))invalid('input fields');
}
function pick(input:Input,...names:string[]):unknown{
  const present=names.filter(name=>input[name]!==undefined);
  if(present.length!==1)return invalid(names[0]);
  return input[present[0]];
}
function optional(input:Input,...names:string[]):unknown{
  const present=names.filter(name=>input[name]!==undefined);
  return present.length?pick(input,...names):undefined;
}
function uint(value:unknown,allowZero=false):string|undefined{
  const s=typeof value==='number'&&Number.isSafeInteger(value)?String(value):typeof value==='string'?value:'';
  if(!/^(0|[1-9][0-9]{0,18})$/.test(s)||(!allowZero&&s==='0')||BigInt(s)>9223372036854775807n)return undefined;
  return s;
}
function integer(value:unknown,field:string,min:number,max:number):number{
  const s=uint(value,true);if(s===undefined)return invalid(field);
  const n=Number(s);if(!Number.isSafeInteger(n)||n<min||n>max)return invalid(field);
  return n;
}
function phone(value:unknown):string{
  const s=text(value,'recipient',16);
  if(/^09[0-9]{9}$/.test(s))return s;
  if(/^\+989[0-9]{9}$/.test(s))return '0'+s.slice(3);
  if(/^9[0-9]{9}$/.test(s))return '0'+s;
  return invalid('recipient');
}
function line(connection:Connection,input:Input):number{
  return integer(optional(input,'sender','lineNumber')??connection.line_number,'lineNumber',1,Number.MAX_SAFE_INTEGER);
}
function mobiles(value:unknown):string[]{
  if(!Array.isArray(value)||!value.length||value.length>100)return invalid('mobiles');
  const items=value.map(phone);if(new Set(items).size!==items.length)return invalid('duplicate mobiles');
  return items;
}
function key(connection:Connection):string{
  const k=text(connection.api_key||connection.token,'api_key',512);
  if(!/^[A-Za-z0-9._~+\/=\-]+$/.test(k))return invalid('api_key');
  return k;
}
function schedule(input:Input):number|null{
  const value=optional(input,'sendDateTime','send_date_time');
  if(value===undefined||value===null)return null;
  const now=Math.floor(Date.now()/1000);
  return integer(value,'sendDateTime',now+3600,now+365*86400);
}
function uuid(value:unknown):string|undefined{
  if(typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value))return value.toLowerCase();
  // Provider documents a compact GUID in the packs listing.
  if(typeof value==='string'&&/^[0-9a-f]{32}$/i.test(value)){const s=value.toLowerCase();return [s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join('-');}
  return undefined;
}
function request(connection:Connection,path:string,method:'GET'|'POST',payload?:unknown,query?:Record<string,string>):RequestSpec{
  const url=new URL(path,ORIGIN);if(url.origin!==ORIGIN)return invalid('origin');
  if(query)for(const [k,v] of Object.entries(query))url.searchParams.set(k,v);
  const headers:Record<string,string>={Accept:'application/json','X-API-KEY':key(connection)};
  if(payload!==undefined)headers['Content-Type']='application/json';
  return {url:url.href,init:{method,headers,cache:'no-store',redirect:'error',...(payload!==undefined?{body:JSON.stringify(payload)}:{})}};
}
function page(input:Input,extra:string[]=[]):Record<string,string>{
  keys(input,['pageNumber','pageSize',...extra]);
  return {pageNumber:String(integer(input.pageNumber??1,'pageNumber',1,10000)),pageSize:String(integer(input.pageSize??25,'pageSize',1,100))};
}
function dateRange(input:Input,query:Record<string,string>){
  const max=4102444800;
  if(input.fromDate===undefined||input.toDate===undefined)return invalid('archive dates required');
  const from=integer(input.fromDate,'fromDate',1,max);
  const to=integer(input.toDate,'toDate',1,max);
  if(to<from||to-from>90*86400)return invalid('archive date range');
  query.fromDate=String(from);query.toDate=String(to);
}
export function buildSmsIrRequest(connection:Connection,operation:string,input:Input):RequestSpec{
  const op=canonical(operation);if(!operations.has(op))return invalid('operation');
  if(op==='health'||op==='balance'||op==='lines'){
    keys(input,[]);return request(connection,op==='lines'?'/v1/line':'/v1/credit','GET');
  }
  if(op==='send'||op==='group'){
    keys(input,[...(op==='send'?['recipient','receptor','phone','mobile']:['receivers','mobiles']),'message','messageText','sender','lineNumber','sendDateTime','send_date_time']);
    const recipients=op==='send'?[phone(pick(input,'recipient','receptor','phone','mobile'))]:mobiles(pick(input,'receivers','mobiles'));
    return request(connection,'/v1/send/bulk','POST',{lineNumber:line(connection,input),messageText:text(pick(input,'message','messageText'),'message',4096),mobiles:recipients,sendDateTime:schedule(input)});
  }
  if(op==='p2p'){
    keys(input,['messages','mobiles','messageTexts','sender','lineNumber','sendDateTime','send_date_time']);
    let recipients:string[],messageTexts:string[];
    if(input.messages!==undefined){
      if(input.mobiles!==undefined||input.messageTexts!==undefined||!Array.isArray(input.messages)||!input.messages.length||input.messages.length>100)return invalid('messages');
      const pairs=input.messages.map(row=>{if(!record(row))return invalid('messages');keys(row,['receiver','message']);return {receiver:row.receiver,message:text(row.message,'message',4096)};});
      recipients=mobiles(pairs.map(row=>row.receiver));messageTexts=pairs.map(row=>row.message);
    }else{
      recipients=mobiles(input.mobiles);
      if(!Array.isArray(input.messageTexts)||input.messageTexts.length!==recipients.length)return invalid('messageTexts');
      messageTexts=input.messageTexts.map(x=>text(x,'message',4096));
    }
    return request(connection,'/v1/send/likeToLike','POST',{lineNumber:line(connection,input),messageTexts,mobiles:recipients,sendDateTime:schedule(input)});
  }
  if(op==='pattern'){
    keys(input,['recipient','receptor','phone','mobile','template','templateId','parameters']);
    const templateId=integer(pick(input,'template','templateId'),'templateId',1,2147483647);
    if(!Array.isArray(input.parameters)||!input.parameters.length||input.parameters.length>30)return invalid('parameters');
    const parameters=input.parameters.map(row=>{
      if(!record(row))return invalid('parameters');keys(row,['name','value']);
      const name=text(row.name,'parameter name',40);if(!/^[A-Za-z0-9_]+$/.test(name))return invalid('parameter name');
      return {name,value:text(row.value,'parameter value',25)};
    });
    if(new Set(parameters.map(row=>row.name.toLowerCase())).size!==parameters.length)return invalid('duplicate parameters');
    return request(connection,'/v1/send/verify','POST',{mobile:phone(pick(input,'recipient','receptor','phone','mobile')),templateId,parameters});
  }
  if(op==='delivery'){
    keys(input,['messageId','messageid']);const id=uint(pick(input,'messageId','messageid'))||invalid('messageId');
    return request(connection,'/v1/send/'+id,'GET');
  }
  if(op==='template'){
    keys(input,['templateId','template']);const id=integer(pick(input,'templateId','template'),'templateId',1,2147483647);
    return request(connection,'/v1/templates/'+id,'GET');
  }
  if(op==='templates'){
    const query=page(input,['status']);
    if(input.status!==undefined)query.status=String(integer(input.status,'status',1,3));
    return request(connection,'/v1/templates','GET',undefined,query);
  }
  if(op==='pack'){
    keys(input,['packId','packid']);const id=uuid(pick(input,'packId','packid'))||invalid('packId');
    return request(connection,'/v1/send/pack/'+id,'GET');
  }
  if(op==='packs')return request(connection,'/v1/send/pack','GET',undefined,page(input));
  if(op==='outbox_live'||op==='inbox_live'||op==='outbox_archive'||op==='inbox_archive'){
    const archive=op.endsWith('_archive');
    const query=page(input,archive?['fromDate','toDate']:op==='inbox_live'?['sortByNewest']:[]);
    if(archive)dateRange(input,query);
    if(op==='inbox_live'&&input.sortByNewest!==undefined){if(typeof input.sortByNewest!=='boolean')return invalid('sortByNewest');query.sortByNewest=String(input.sortByNewest);}
    const path='/v1/'+(op.startsWith('outbox')?'send':'receive')+'/'+(archive?'archive':'live');
    return request(connection,path,'GET',undefined,query);
  }
  return invalid('operation');
}
const rejectedCodes=new Set([10,11,12,13,14,20,101,102,103,104,105,106,107,108,109,110,111,112,113,114,115,116,117,118,119,123]);
function failure(op:string,code='SMSIR_INVALID_RESPONSE'):Result{return {ok:false,status:mutating.has(op)?'unknown':'failed',code};}
function decimal(value:unknown):string|undefined{
  const s=typeof value==='number'&&Number.isFinite(value)&&Math.abs(value)<=Number.MAX_SAFE_INTEGER?String(value):typeof value==='string'?value:'';
  return /^-?(0|[1-9][0-9]{0,14})(\.[0-9]{1,6})?$/.test(s)?s:undefined;
}
function timestamp(value:unknown):number|undefined{
  const s=uint(value,true);return s!==undefined&&Number(s)<=4102444800?Number(s):undefined;
}
function deliveryStatus(value:number|null):string{
  switch(value){case 1:return 'delivered';case 2:return 'not_delivered';case 3:return 'processing';case 4:return 'carrier_failed';case 5:return 'carrier';case 6:return 'failed';case 7:return 'blocked';case null:return 'pending';default:return 'unknown';}
}
function deliveryRow(value:unknown){
  if(!record(value))return undefined;
  const messageId=uint(value.messageId);
  const state=value.deliveryState===null?null:typeof value.deliveryState==='number'&&Number.isInteger(value.deliveryState)&&value.deliveryState>=0&&value.deliveryState<=255?value.deliveryState:undefined;
  if(!messageId||state===undefined)return undefined;
  const sent=timestamp(value.sendDateTime),delivered=timestamp(value.deliveryDateTime);
  return {messageId,providerStatus:state,status:deliveryStatus(state),...(sent!==undefined?{sendDateTime:sent}:{}),...(delivered!==undefined?{deliveryDateTime:delivered}:{})};
}
function templateRow(value:unknown){
  if(!record(value))return undefined;
  const id=uint(value.id);
  if(!id||typeof value.status!=='number'||![1,2,3].includes(value.status)||typeof value.type!=='number'||![1,2,3,100].includes(value.type)||!Array.isArray(value.parameters)||value.parameters.length>30)return undefined;
  const parameters:string[]=[];
  for(const param of value.parameters){if(!record(param)||typeof param.name!=='string'||! /^[A-Za-z0-9_]{1,40}$/.test(param.name))return undefined;parameters.push(param.name);}
  // Provider free text (template/title/rejection details) may be sensitive.
  return {id,status:value.status,type:value.type,parameters};
}
function packRow(value:unknown){
  if(!record(value))return undefined;
  const packId=uuid(value.packId),recipientCount=uint(value.recipientCount,true),creationDateTime=timestamp(value.creationDateTime);
  return packId&&recipientCount!==undefined&&creationDateTime!==undefined?{packId,recipientCount,creationDateTime}:undefined;
}
function inboxRow(value:unknown){
  if(!record(value))return undefined;
  const receivedDateTime=timestamp(value.receivedDateTime),receiveReturnId=uint(value.receiveReturnId);
  if(receivedDateTime===undefined)return undefined;
  return {receivedDateTime,...(receiveReturnId?{receiveReturnId}:{})};
}
export function parseSmsIrResult(operation:string,status:number,body:unknown):Result{
  const op=canonical(operation);if(!operations.has(op))return {ok:false,status:'failed',code:'SMSIR_UNSUPPORTED_OPERATION'};
  if(!Number.isInteger(status)||status<100||status>=500||status===429)return failure(op,'SMSIR_TRANSPORT');
  if(!record(body)||typeof body.status!=='number'||!Number.isInteger(body.status))return failure(op);
  if(status!==200||body.status!==1){
    if(rejectedCodes.has(body.status)&&[200,400,401].includes(status))return {ok:false,status:'rejected',code:'SMSIR_'+body.status};
    return failure(op);
  }
  const data=body.data;
  if(op==='health'||op==='balance'){
    const balance=decimal(data);if(balance===undefined)return failure(op);
    return {ok:true,status:op==='health'?'connected':'ok',entries:{balance}};
  }
  if(op==='lines'){
    if(!Array.isArray(data)||data.length>500)return failure(op);
    const lines=data.map(x=>uint(x));if(lines.some(x=>x===undefined))return failure(op);
    return {ok:true,status:'ok',entries:lines};
  }
  if(op==='pattern'){
    if(!record(data))return failure(op);
    const messageId=uint(data.messageId);if(!messageId)return failure(op);
    return {ok:true,status:'accepted',messageId,entries:[{messageId,status:'accepted'}]};
  }
  if(op==='send'||op==='group'||op==='p2p'){
    if(!record(data)||!Array.isArray(data.messageIds)||!data.messageIds.length||data.messageIds.length>100||(op==='send'&&data.messageIds.length!==1))return failure(op);
    const packId=uuid(data.packId);if(!packId)return failure(op);
    const results:Array<{messageId?:string;status:string}>=[];
    for(const id of data.messageIds){
      if(id===null){results.push({status:'invalid_receiver'});continue;}
      if(id===0||id==='0'){results.push({status:'blocked'});continue;}
      const messageId=uint(id);if(!messageId)return failure(op);results.push({messageId,status:'accepted'});
    }
    const accepted=results.filter(row=>row.messageId).length;
    const state=accepted===results.length?'accepted':accepted?'partial':'rejected';
    return {ok:state==='accepted',status:state,entries:{packId,results},...(results.length===1&&results[0].messageId?{messageId:results[0].messageId}:{})};
  }
  if(op==='delivery'){
    const item=deliveryRow(data);if(!item)return failure(op);
    return {ok:true,status:item.status,messageId:item.messageId,entries:[item]};
  }
  if(op==='template'){
    const item=templateRow(data);if(!item)return failure(op);
    return {ok:true,status:'ok',entries:item};
  }
  if(!Array.isArray(data)||data.length>100)return failure(op);
  const project=op==='templates'?templateRow:op==='packs'?packRow:op.startsWith('inbox')?inboxRow:deliveryRow;
  const entries=data.map((value:unknown)=>project(value));
  if(entries.some(row=>row===undefined))return failure(op);
  return {ok:true,status:'ok',entries};
}
