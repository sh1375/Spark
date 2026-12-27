// RahyabBulk developer guide v3.3 (Winter 1403), user-provided 21-page PDF.
// SOAP scalar methods and the explicitly supplied REST contract are enabled.
// VAS, consuming inbox reads, complex .NET arrays and the inconsistent short-code
// signature require a separately verified WSDL/authorized workflow.
// Pure adapter; no network I/O, logging, arbitrary destination or query strings.
type Connection = {
  api_key?: string; token?: string; username?: string; password?: string; line_number?: string;
};
type Fields = Record<string,unknown>;
type ParseContext = { requestedIds?: readonly unknown[]; expectedRecipients?: number; lastRowId?: unknown };
type Result = { ok:boolean; status:string; code?:string; entries?:unknown; messageId?:string };
type Operation = 'hello'|'account-info'|'account-info-xml'|'send'|'delivery'|'delivery-older'|'delivery-by-local-id'|'receive';

const ENDPOINT='https://rahyabbulk.ir:8443/WebService/SMS.asmx';
const REST_ORIGIN='https://rahyabbulk.ir:8443';
// Scheduler must enforce these intervals per provider account, across workers.
export const RAHYAB_LIMITS={maxItems:100,maxPackedChars:1000,maxMessageChars:1600,deliveryMinMs:1100,otherReadMinMs:3100,deliveryFreshHours:6,olderDeliveryMinMs:3100,olderDeliveryWindows:[[4,12],[16,24]],inboxMaxItems:50,inboxRetentionHours:48} as const;
const SERVICE='http://tempuri.org/';
const SOAP_NS='http://schemas.xmlsoap.org/soap/envelope/';
const XML_MAX=256*1024;
const LONG_MAX='9223372036854775807';
const bad=(code='RAHYAB_INVALID_INPUT'):never=>{throw new Error(code);};
const own=(v:Fields,key:string)=>Object.prototype.hasOwnProperty.call(v,key);
const object=(v:unknown):v is Fields=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const operations=new Map<string,Operation>([
  ['hello','hello'],['hello-world','hello'],['hello_world','hello'],['HelloWorld','hello'],
  ['test','account-info'],['test-connection','account-info'],['balance','account-info'],['account-info','account-info'],['account_info','account-info'],['get_info','account-info'],['doGetInfo','account-info'],
  ['account-info-xml','account-info-xml'],['account_info_xml','account-info-xml'],['get_info_xml','account-info-xml'],['getInfoXML','account-info-xml'],
  ['send','send'],['send-simple','send'],['send-group','send'],['send_group','send'],['group','send'],['doSendSMS','send'],
  ['delivery','delivery'],['status','delivery'],['status-list','delivery'],['get_delivery','delivery'],['doGetDelivery','delivery'],
  ['delivery-older','delivery-older'],['delivery_older','delivery-older'],['get_delivery_older','delivery-older'],['doGetDeliveryOlder','delivery-older'],
  ['delivery-by-local-id','delivery-by-local-id'],['check-client-id','delivery-by-local-id'],['check_client_id','delivery-by-local-id'],['doCheckClientID','delivery-by-local-id'],
  ['receive','receive'],['doReceiveSMS','receive'],
]);
const methods:Record<Operation,string>={
  'hello':'HelloWorld','account-info':'doGetInfo','account-info-xml':'getInfoXML',
  'send':'doSendSMS','delivery':'doGetDelivery','delivery-older':'doGetDeliveryOlder',
  'delivery-by-local-id':'doCheckClientID','receive':'doReceiveSMS',
};
const opOf=(value:string)=>operations.get(value)??bad('RAHYAB_OPERATION_UNSUPPORTED');

function only(input:Fields,allowed:readonly string[]) {
  if(!object(input)||Object.keys(input).some(k=>!allowed.includes(k))) bad();
}
function pick(input:Fields,keys:readonly string[],required=false):unknown {
  const given=keys.filter(k=>own(input,k));
  if(given.length>1||(required&&given.length!==1)) bad();
  return given.length?input[given[0]]:undefined;
}
function xmlCodepoint(cp:number):boolean {
  return cp===9||cp===10||cp===13||(cp>=0x20&&cp<=0xD7FF)||(cp>=0xE000&&cp<=0xFFFD)||(cp>=0x10000&&cp<=0x10FFFF);
}
function xmlSafe(value:string):boolean {
  for(const c of value) if(!xmlCodepoint(c.codePointAt(0)!)) return false;
  return true;
}
function secret(v:unknown,max:number):string {
  if(typeof v!=='string'||!v.length||v.length>max||!v.trim()||!xmlSafe(v)||/[\r\n\t]/.test(v)) return bad();
  return v;
}
function auth(c:Connection,withPassword:boolean):[string,string][] {
  // Token is the documented replacement for uUsername; the password becomes
  // an inert arbitrary >=5-character field, not the account password.
  const token=c.token||c.api_key;
  const username=token?secret(token,512):secret(c.username,20);
  if(!withPassword)return [['uUsername',username]];
  return [['uUsername',username],['uPassword',token?'aBcD1':secret(c.password,20)]];
}
function xmlEscape(v:string):string {
  return v.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');
}
function long(v:unknown,zero=false):string|undefined {
  const s=typeof v==='number'&&Number.isSafeInteger(v)?String(v):typeof v==='string'?v:undefined;
  if(!s||!/^(0|[1-9]\d{0,18})$/.test(s)||(!zero&&s==='0')||s.length>LONG_MAX.length||(s.length===LONG_MAX.length&&s>LONG_MAX))return;
  return s;
}
function requiredLong(v:unknown,zero=false):string {return long(v,zero)??bad();}
function list(v:unknown,max=100):unknown[] {
  const xs=Array.isArray(v)?v:typeof v==='string'?v.split(/[;,]/):[v];
  if(!xs.length||xs.length>max||xs.some(x=>x===undefined||x===null||x===''))bad();
  return xs;
}
function joined(xs:string[]):string {
  // PDF caps the concatenated uCellphones/uReturnIDs/uClientIDs string
  // at 1000 characters as well as a maximum 100 items.
  const value=xs.join(';'); if(value.length>1000)bad(); return value;
}
function mobile(v:unknown):string {
  if(typeof v!=='string'||v.length>16)return bad();
  const match=/^(?:0|98|\+98|0098)?(9\d{9})$/.exec(v);
  if(!match)return bad();
  return '0'+match[1];
}
function shortcode(v:unknown):string {
  if(typeof v!=='string'||!/^\d{3,20}$/.test(v))return bad(); return v;
}
function message(v:unknown):string {
  // The method table states 4000 but the documented error table caps 1600.
  // Choose 1600 until the actual line's larger limit is independently verified.
  if(typeof v!=='string'||!v.trim()||v.length>1600||!xmlSafe(v))return bad();
  return v;
}
function flag(v:unknown,defaultValue:boolean):boolean {
  if(v===undefined)return defaultValue; if(typeof v!=='boolean')return bad(); return v;
}
const recipientKeys=['mobiles','recipients','receptor','recipient','phone','to'] as const;
const messageKeys=['message','text'] as const;
const senderKeys=['line_number','sender','short_code','shortCode'] as const;
const returnIdKeys=['returnIds','returnIDs','messageIds','messageid','messageId','ids'] as const;
const clientIdKeys=['clientIds','clientIDs','clientId','localIds','localid','localId'] as const;
const rowKeys=['lastRowId','lastRowID','last_row_id'] as const;

export function buildRahyabRequest(connection:Connection,operation:string,input:Fields):{url:string;init:RequestInit} {
  const op=opOf(operation);
  const method=methods[op];
  let params:[string,string][]=[];
  switch(op) {
    case 'hello': only(input,[]); break;
    case 'account-info':
    case 'account-info-xml':
      only(input,[]); params=auth(connection,true); break;
    case 'send': {
      only(input,[...recipientKeys,...messageKeys,...senderKeys,'isFarsi','isFlash']);
      const recipients=list(pick(input,recipientKeys,true)).map(mobile);
      const text=message(pick(input,messageKeys,true));
      const from=shortcode(pick(input,senderKeys)??connection.line_number);
      if(new Set(recipients).size!==recipients.length)bad();
      params=[...auth(connection,true),['uNumber',from],['uCellphones',joined(recipients)],['uMessage',text],
        ['uFarsi',String(flag(input.isFarsi,/[\u0600-\u06FF]/.test(text)))],['uTopic','false'],
        ['uFlash',String(flag(input.isFlash,false))],['uUDH','']];
      break;
    }
    case 'delivery':
    case 'delivery-older': {
      only(input,returnIdKeys);
      const ids=list(pick(input,returnIdKeys,true)).map(v=>requiredLong(v));
      if(new Set(ids).size!==ids.length)bad();
      // Both documented signatures contain only username and ReturnIDs.
      params=[...auth(connection,false),['uReturnIDs',joined(ids)]];
      break;
    }
    case 'delivery-by-local-id': {
      only(input,clientIdKeys);
      const ids=list(pick(input,clientIdKeys,true)).map(v=>requiredLong(v));
      if(new Set(ids).size!==ids.length)bad();
      params=[...auth(connection,false),['uClientIDs',joined(ids)]];
      break;
    }
    case 'receive':
      only(input,rowKeys);params=[...auth(connection,true),['uLastRowID',requiredLong(pick(input,rowKeys)??0,true)]];break;
  }
  const body='<?xml version="1.0" encoding="utf-8"?>'+
    '<soap:Envelope xmlns:soap="'+SOAP_NS+'"><soap:Body><'+method+' xmlns="'+SERVICE+'">'+
    params.map(([k,v])=>'<'+k+'>'+xmlEscape(v)+'</'+k+'>').join('')+
    '</'+method+'></soap:Body></soap:Envelope>';
  return {url:ENDPOINT,init:{
    method:'POST',headers:{'Content-Type':'text/xml; charset=utf-8','SOAPAction':'"'+SERVICE+method+'"',Accept:'text/xml'},
    body,redirect:'error',cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',
  }};
}

// Portable, deliberately strict XML tokenizer for the documented scalar result
// grammar. No DOM/browser dependency, DTD, external entities, arbitrary entity
// expansion, processing instructions (except initial declaration), comments,
// unbounded recursion or malformed XML recovery. Never serialize raw nodes.
type XmlNode={qname:string;name:string;ns:string;children:XmlNode[];text:string;prefixes:Map<string,string>};
const qnamePattern=/^[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?$/;
const xmlError=():never=>{throw new Error('RAHYAB_XML_INVALID');};

function decodeXml(s:string):string {
  // Decode predefined and numeric references once. Stray/unknown entities
  // fail closed; an escaped '&lt;' remains data, not a second outer token.
  let output='',cursor=0;
  while(cursor<s.length){
    const amp=s.indexOf('&',cursor);
    if(amp<0){output+=s.slice(cursor);break;}
    output+=s.slice(cursor,amp);
    const m=/^&(amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/.exec(s.slice(amp,amp+16));
    if(!m)return xmlError();
    const entities:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"};
    if(m[1].startsWith('#')){
      const cp=m[1].startsWith('#x')?parseInt(m[1].slice(2),16):parseInt(m[1].slice(1),10);
      if(!xmlCodepoint(cp))return xmlError();
      output+=String.fromCodePoint(cp);
    }else{
      output+=entities[m[1]];
    }
    cursor=amp+m[0].length;
  }
  if(!xmlSafe(output))return xmlError();
  return output;
}
function parseXml(raw:string):XmlNode {
  if(typeof raw!=='string'||raw.length>XML_MAX||new TextEncoder().encode(raw).byteLength>XML_MAX||!xmlSafe(raw))return xmlError();
  let s=raw.replace(/^\uFEFF/,'').trim(),i=0,nodes=0;
  if(s.startsWith('<?xml')){
    const declaration=/^<\?xml\s+version=(["'])1\.0\1(?:\s+encoding=(["'])(?:utf-8|utf-16)\2)?(?:\s+standalone=(["'])(?:yes|no)\3)?\s*\?>/i.exec(s);
    if(!declaration)return xmlError(); i=declaration[0].length;
  }
  let root:XmlNode|undefined; const stack:XmlNode[]=[];
  const appendText=(rawText:string,decode:boolean)=>{
    if(!stack.length){if(rawText.trim())xmlError();return;}
    if(decode&&rawText.includes(']]>'))xmlError();
    stack[stack.length-1].text+=decode?decodeXml(rawText):rawText;
  };
  while(i<s.length){
    if(s[i]!=='<'){
      const end=s.indexOf('<',i);appendText(s.slice(i,end<0?s.length:end),true);i=end<0?s.length:end;continue;
    }
    if(s.startsWith('<![CDATA[',i)){
      if(!stack.length)return xmlError();
      const end=s.indexOf(']]>',i+9);if(end<0)return xmlError();
      appendText(s.slice(i+9,end),false);i=end+3;continue;
    }
    if(s.startsWith('<!',i)||s.startsWith('<?',i))return xmlError();
    let end=i+1,quote='';
    for(;end<s.length;end++){
      const c=s[end];if(end-i>8192)return xmlError();
      if(quote){if(c===quote)quote='';}
      else if(c==='"'||c==="'")quote=c;
      else if(c==='>')break;
      else if(c==='<')return xmlError();
    }
    if(end>=s.length||quote)return xmlError();
    let tag=s.slice(i+1,end);i=end+1;
    if(tag.startsWith('/')){
      const name=tag.slice(1).trimEnd();
      if(!qnamePattern.test(name)||stack.length===0||stack[stack.length-1].qname!==name)return xmlError();
      stack.pop();continue;
    }
    const empty=tag.endsWith('/');if(empty)tag=tag.slice(0,-1);
    const start=/^([A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?)(?=\s|$)/.exec(tag);
    if(!start||++nodes>4096||stack.length>=20)return xmlError();
    const qname=start[1];let rest=tag.slice(start[0].length);
    const attrs=new Map<string,string>();
    while(rest.trim()){
      const a=/^\s+([A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/.exec(rest);
      if(!a||attrs.has(a[1])||attrs.size>=32)return xmlError();
      attrs.set(a[1],decodeXml(a[2]??a[3]??''));rest=rest.slice(a[0].length);
    }
    const parent=stack[stack.length-1];
    const prefixes=new Map<string,string>(parent?.prefixes??[['xml','http://www.w3.org/XML/1998/namespace']]);
    for(const [k,v] of attrs){
      if(k==='xmlns')prefixes.set('',v);
      else if(k.startsWith('xmlns:')){
        const prefix=k.slice(6);if(!v||prefix==='xmlns'||prefix==='xml')return xmlError();
        prefixes.set(prefix,v);
      }
    }
    for(const [k] of attrs){if(k.includes(':')&&!k.startsWith('xmlns:')&&!prefixes.has(k.split(':')[0]))return xmlError();}
    const parts=qname.split(':'),prefix=parts.length===2?parts[0]:'',name=parts[parts.length-1];
    if(prefix&&!prefixes.has(prefix))return xmlError();
    const node:XmlNode={qname,name,ns:prefixes.get(prefix)||'',children:[],text:'',prefixes};
    if(parent)parent.children.push(node);else{if(root)return xmlError();root=node;}
    if(!empty)stack.push(node);
  }
  if(stack.length||!root)return xmlError();
  return root;
}
function oneNode(parent:XmlNode,name:string,ns=parent.ns):XmlNode {
  const matches=parent.children.filter(c=>c.name===name&&c.ns===ns);
  if(matches.length!==1)return xmlError();return matches[0];
}
function ensureChildren(parent:XmlNode,allowed:readonly string[]) {
  if(parent.text.trim()||parent.children.some(c=>c.ns!==parent.ns||!allowed.includes(c.name)))xmlError();
}
function leaf(node:XmlNode):string {if(node.children.length)return xmlError();return node.text.trim();}
function soapResult(raw:string,method:string):string {
  const envelope=parseXml(raw);
  if(envelope.name!=='Envelope'||envelope.ns!==SOAP_NS)return xmlError();
  ensureChildren(envelope,['Header','Body']);
  const headers=envelope.children.filter(c=>c.name==='Header');if(headers.length>1)return xmlError();
  const body=oneNode(envelope,'Body');
  if(body.text.trim()||body.children.length!==1)return xmlError();
  const response=body.children[0];
  if(response.name!==method+'Response'||response.ns!==SERVICE)return xmlError();
  ensureChildren(response,[method+'Result']);
  if(response.children.length!==1)return xmlError();
  return leaf(oneNode(response,method+'Result',SERVICE));
}

function failed(code:string,status='rejected'):Result{return {ok:false,status,code};}
const malformed=()=>failed('RAHYAB_RESPONSE_INVALID','unknown');
function safeError(raw:string):Result|undefined {
  if(!/^!?Error[!\s]/i.test(raw))return;
  const value=raw.toLowerCase();
  // Only fixed codes leave this layer. Provider prose may contain credentials,
  // client IPs, phone numbers, OTPs, raw SQL or support/debug identifiers.
  if(value.includes('authentication')||value.includes('username or password')||value.includes('password is empty')||value.includes('username is empty'))return failed('AUTHENTICATION');
  if(value.includes('authorization')||value.includes('ip is invalid')||value.includes('ip not registered'))return failed('AUTHORIZATION');
  if(value.includes('credit is not enough')||value.includes('insufficient credit'))return failed('INSUFFICIENT_CREDIT');
  if((value.includes('account')&&(value.includes('expired')||value.includes('inactive')||value.includes('not active')))||value.includes('user is expired')||value.includes('user is not active'))return failed('ACCOUNT_UNAVAILABLE');
  if(value.includes('shortcode')&&(value.includes('expired')||value.includes('invalid')||value.includes('not active')||value.includes('empty')))return failed('SENDER_INVALID');
  if(value.includes('blacklist')||value.includes('maybe blocked')||value.includes('ban rules'))return failed('RECIPIENT_BLOCKED');
  if(value.includes('mobile format')||value.includes('mobile prefix')||value.includes('cellphones is empty'))return failed('RECIPIENT_INVALID');
  if(value.includes('message is')||value.includes('filtered because'))return failed('MESSAGE_INVALID');
  if(value.includes('array length')||value.includes('arrays length')||value.includes('parameter is invalid')||value.includes('max 100')||value.includes('returnids is empty')||value.includes('clientids is empty'))return failed('INPUT_INVALID');
  if(value.includes('max requests per minute'))return failed('RATE_LIMITED','unknown');
  if(value.includes('not found')||value.includes('no data'))return failed('NO_DATA','unknown');
  if(value.includes('temporarily out of service'))return failed('PROVIDER_UNAVAILABLE','unknown');
  return failed('PROVIDER_ERROR','unknown');
}
function credit(v:string):string|undefined {return /^(?:0|[1-9]\d{0,18})(?:\.\d{1,8})?$/.test(v)?v:undefined;}
function date(v:string):string|undefined {
  // Provider documents yyyy-MM-dd and ISO-like local timestamps without
  // explicit timezone. Preserve string without inventing UTC conversion.
  const m=/^(\d{4})-(\d{1,2})-(\d{1,2})(?:T(\d{2}):(\d{2}):(\d{2}))?$/.exec(v);
  if(!m)return;
  const [year,month,day]=m.slice(1,4).map(Number);
  if(year<1000||month<1||month>12||day<1||day>31)return;
  const check=new Date(Date.UTC(year,month-1,day));
  if(check.getUTCFullYear()!==year||check.getUTCMonth()!==month-1||check.getUTCDate()!==day)return;
  if(m[4]!==undefined&&(Number(m[4])>23||Number(m[5])>59||Number(m[6])>59))return;
  return String(year)+'-'+String(month).padStart(2,'0')+'-'+String(day).padStart(2,'0')+(m[4]===undefined?'':'T'+m.slice(4,7).join(':'));
}
function codeStatus(v:string):string|undefined {
  switch(v){case '0':return 'operator-sent';case '2':return 'delivered';case '5':return 'undelivered';case '9':return 'blocked';case '-1':return 'unknown';default:return;}
}
function contextIds(context:ParseContext):string[]|undefined {
  if(context.requestedIds===undefined)return;
  if(!Array.isArray(context.requestedIds))return bad();
  const ids=list(context.requestedIds).map(v=>requiredLong(v));
  if(new Set(ids).size!==ids.length)return bad();return ids;
}
function splitResult(raw:string):string[] {
  const values=raw.split(';').map(v=>v.trim());if(values[values.length-1]==='')values.pop();
  if(!values.length||values.length>100||values.some(v=>!v))return xmlError();return values;
}
function parseSend(raw:string,context:ParseContext):Result {
  const m=/^Send OK\.\s*(<ReturnIDs>[\s\S]*<\/ReturnIDs>)\s*$/.exec(raw);
  if(!m)return malformed();
  const inner=parseXml(m[1]);if(inner.ns||inner.name!=='ReturnIDs')return malformed();
  const ids=splitResult(leaf(inner));
  if(context.expectedRecipients!==undefined&&(!Number.isSafeInteger(context.expectedRecipients)||context.expectedRecipients<1||context.expectedRecipients>100||context.expectedRecipients!==ids.length))return malformed();
  if(ids.some(v=>v!=='-1'&&!long(v)))return malformed();
  const accepted=ids.every(v=>v!=='-1');
  const entries=ids.map((v,position)=>({position,status:v==='-1'?'rejected':'accepted',...(v==='-1'?{}:{messageId:v})}));
  const single=ids.length===1&&accepted?{messageId:ids[0]}:{};
  return {ok:accepted,status:accepted?'accepted':'unknown',entries,...single,...(!accepted?{code:'RAHYAB_SEND_OUTCOME'}:{})};
}
function parseDelivery(raw:string,context:ParseContext):Result {
  const values=splitResult(raw),ids=contextIds(context);
  if(ids&&ids.length!==values.length)return malformed();
  const entries=values.map((v,position)=>({position,status:codeStatus(v),code:v,...(ids?{messageId:ids[position]}:{})}));
  if(entries.some(v=>v.status===undefined))return malformed();
  return {ok:true,status:entries.length===1?entries[0].status!:'ok',entries,...(ids?.length===1?{messageId:ids[0]}:{})};
}
function parseNamedDelivery(raw:string,context:ParseContext,local:boolean):Result {
  const pairs=splitResult(raw),ids=contextIds(context);
  const out=new Map<string,Fields>();
  for(const pair of pairs){
    const m=(local?/^([1-9]\d{0,18})\s*,\s*(-1|[1-9]\d{0,18})$/:/^([1-9]\d{0,18})\s*:\s*(0|2|5|9|-1)$/).exec(pair);
    if(!m||!long(m[1])||out.has(m[1])||(ids&&!ids.includes(m[1])))return malformed();
    if(local){
      if(m[2]!=='-1'&&!long(m[2]))return malformed();
      out.set(m[1],{localId:m[1],status:m[2]==='-1'?'unknown':'accepted',...(m[2]==='-1'?{}:{messageId:m[2]})});
    }else out.set(m[1],{messageId:m[1],status:codeStatus(m[2]),code:m[2]});
  }
  const entries=ids?ids.map(id=>out.get(id)??{[local?'localId':'messageId']:id,status:'unknown'}):[...out.values()];
  return {ok:true,status:entries.length===1?String(entries[0].status):'ok',entries,...(entries.length===1&&typeof entries[0].messageId==='string'?{messageId:entries[0].messageId}:{})};
}
function parseInfo(raw:string):Result {
  const parts=raw.split(';').map(v=>v.trim());if(parts[parts.length-1]==='')parts.pop();
  if(parts.length!==3||parts[0]!=='OK')return malformed();
  const balance=credit(parts[1]),expireDate=date(parts[2]);
  return balance!==undefined&&expireDate?{ok:true,status:'ok',entries:{credit:balance,expireDate}}:malformed();
}
function parseInfoXml(raw:string):Result {
  const root=parseXml(raw);if(root.name!=='UserAllInformation'||root.ns)return malformed();
  ensureChildren(root,['UserInfo','PriceInfo','ShortCodes']);
  const user=oneNode(root,'UserInfo');ensureChildren(user,['CreditType','Credit','Active','ExpireDate']);
  const type=leaf(oneNode(user,'CreditType')),balance=credit(leaf(oneNode(user,'Credit'))),
    active=leaf(oneNode(user,'Active')),expiry=date(leaf(oneNode(user,'ExpireDate')));
  if(!/^[A-Z]{1,12}$/.test(type)||balance===undefined||!['0','1'].includes(active)||!expiry)return malformed();
  const prices=oneNode(root,'PriceInfo');ensureChildren(prices,['Provider']);
  if(prices.children.length>50)return malformed();
  const pricing=prices.children.map(p=>{
    ensureChildren(p,['Name','UnicodePrice','NonUnicodePrice']);
    const name=leaf(oneNode(p,'Name')),unicode=credit(leaf(oneNode(p,'UnicodePrice'))),nonUnicode=credit(leaf(oneNode(p,'NonUnicodePrice')));
    if(!/^[A-Za-z0-9 -]{1,32}$/.test(name)||unicode===undefined||nonUnicode===undefined)return xmlError();
    return {provider:name,unicodePrice:unicode,nonUnicodePrice:nonUnicode};
  });
  const lines=oneNode(root,'ShortCodes');ensureChildren(lines,['ShortCode']);
  if(lines.children.length>100||lines.children.some(c=>!/^\d{3,20}$/.test(leaf(c))))return malformed();
  return {ok:true,status:'ok',entries:{creditType:type,credit:balance,active:active==='1',expireDate:expiry,pricing,shortCodeCount:lines.children.length}};
}
function cursor(context:ParseContext):string {return context.lastRowId===undefined?'0':requiredLong(context.lastRowId,true);}
function noRows(context:ParseContext):Result {return {ok:true,status:'ok',entries:{count:0,nextRowId:cursor(context),rows:[]}};}
function parseReceive(raw:string,context:ParseContext):Result {
  const root=parseXml(raw);if(root.name!=='smsBatch'||root.ns||root.children.length>50)return malformed();
  ensureChildren(root,['sms']);let nextRowId=cursor(context);const seen=new Set<string>();
  const entries=root.children.map(s=>{
    ensureChildren(s,['rowID','origAddr','destAddr','time','message']);
    const rowId=long(leaf(oneNode(s,'rowID'))),time=leaf(oneNode(s,'time'));
    // Verify the known envelope without returning message contents or raw numbers.
    leaf(oneNode(s,'origAddr'));leaf(oneNode(s,'destAddr'));leaf(oneNode(s,'message'));
    if(!rowId||seen.has(rowId)||!/^\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}$/.test(time))return xmlError();seen.add(rowId);
    if(rowId.length>nextRowId.length||(rowId.length===nextRowId.length&&rowId>nextRowId))nextRowId=rowId;
    return {rowId,receivedAt:time};
  });
  // This cursor-based method does not mark messages. Callers must not advance a
  // durable inbox cursor from this projected diagnostic without storing the
  // authorized original records via an independent protected ingestion flow.
  return {ok:true,status:'ok',entries:{count:entries.length,nextRowId,rows:entries}};
}

export function parseRahyabResult(operation:string,status:number,body:unknown,context:ParseContext={}):Result {
  let op:Operation; try{op=opOf(operation);}catch{return failed('RAHYAB_OPERATION_UNSUPPORTED');}
  if(status!==200)return failed(status>=100&&status<=599?String(status):'HTTP_UNKNOWN','unknown');
  if(typeof body!=='string')return malformed();
  try{
    const raw=soapResult(body,methods[op]);
    if(op==='receive'&&/^!?Error[!\s].*(?:new sms not found|no data found)/i.test(raw))
      return noRows(context);
    const error=safeError(raw); if(error)return error;
    switch(op){
      case 'hello':return raw==='Hello World'?{ok:true,status:'ok'}:malformed();
      case 'account-info':return parseInfo(raw);
      case 'account-info-xml':return parseInfoXml(raw);
      case 'send':return parseSend(raw,context);
      case 'delivery':return parseDelivery(raw,context);
      case 'delivery-older':return parseNamedDelivery(raw,context,false);
      case 'delivery-by-local-id':return parseNamedDelivery(raw,context,true);
      case 'receive':return parseReceive(raw,context);
    }
  }catch{return malformed();}
}


// REST contract supplied separately by the user. Credential-bearing calls
// are POST with UTF-8 form encoding, even where GET is accepted by the vendor.
type RestOperation='ip'|'account-info-xml'|'send'|'delivery'|'receive';
function restOpOf(value:string):RestOperation{
  if(['ip','reachability','test-connection','test_connection','hello','hello-world'].includes(value))return 'ip';
  if(['test','account-info','account_info','account-info-xml','account_info_xml','balance','get_info_xml','getInfoXML'].includes(value))return 'account-info-xml';
  const op=opOf(value);
  if(op==='send'||op==='delivery'||op==='receive')return op;
  return bad('RAHYAB_OPERATION_UNSUPPORTED');
}
function formAuth(c:Connection,withPassword:boolean):[string,string][] {
  return auth(c,withPassword).map(([k,v]):[string,string]=>[k==='uUsername'?'username':'password',v]);
}
export function buildRahyabRestRequest(connection:Connection,operation:string,input:Fields):{url:string;init:RequestInit}{
  const op=restOpOf(operation);const p=new URLSearchParams();let path='';
  const appendAuth=(withPassword:boolean)=>{for(const [k,v] of formAuth(connection,withPassword))p.set(k,v);};
  switch(op){
    case 'ip':only(input,[]);path='/ip.ashx';break;
    case 'account-info-xml':
      only(input,[]);appendAuth(true);path='/url/GetInfoXML.ashx';break;
    case 'send':{
      only(input,[...recipientKeys,...messageKeys,...senderKeys,'isFarsi']);
      const recipients=list(pick(input,recipientKeys,true));
      // The supplied REST parameter schema has a single destination; use a
      // separate authorized dispatch per phone instead of guessing delimiters.
      if(recipients.length!==1)return bad();
      const text=message(pick(input,messageKeys,true));
      appendAuth(true);p.set('from',shortcode(pick(input,senderKeys)??connection.line_number));
      p.set('to',mobile(recipients[0]));p.set('farsi',String(flag(input.isFarsi,/[\u0600-\u06FF]/.test(text))));p.set('message',text);
      path='/url/send.ashx';break;
    }
    case 'delivery':{
      only(input,returnIdKeys);
      const ids=list(pick(input,returnIdKeys,true)).map(v=>requiredLong(v));
      if(new Set(ids).size!==ids.length)return bad();
      appendAuth(false);p.set('ReturnIDs',joined(ids));path='/url/delivery.ashx';break;
    }
    case 'receive':
      only(input,rowKeys);appendAuth(true);p.set('LastRowID',requiredLong(pick(input,rowKeys)??0,true));
      path='/url/receive.ashx';break;
  }
  const headers:Record<string,string>={Accept:'text/plain,application/xml,text/xml'};
  const init:RequestInit={method:op==='ip'?'GET':'POST',headers,redirect:'error',cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer'};
  if(op!=='ip'){headers['Content-Type']='application/x-www-form-urlencoded;charset=utf-8';init.body=p.toString();}
  return {url:REST_ORIGIN+path,init};
}

function ipFamily(raw:string):4|6|undefined {
  const parts=raw.split('.');
  if(parts.length===4&&parts.every(v=>/^(0|[1-9]\d{0,2})$/.test(v)&&Number(v)<=255))return 4;
  if(raw.includes(':')&&/^[0-9A-Fa-f:.]{2,45}$/.test(raw)){
    try{const u=new URL('https://['+raw+']/');if(u.hostname.startsWith('['))return 6;}catch{/* invalid */}
  }
}
export function parseRahyabRestResult(operation:string,status:number,body:unknown,context:ParseContext={}):Result{
  let op:RestOperation;try{op=restOpOf(operation);}catch{return failed('RAHYAB_OPERATION_UNSUPPORTED');}
  if(status!==200)return failed(status>=100&&status<=599?String(status):'HTTP_UNKNOWN','unknown');
  if(typeof body!=='string'||body.length>XML_MAX||new TextEncoder().encode(body).byteLength>XML_MAX||!xmlSafe(body))return malformed();
  try{
    const raw=body.replace(/^\uFEFF/,'').trim();
    if(op==='receive'&&(!raw||/^!?Error[!\s].*(?:new sms not found|no data found)/i.test(raw)))return noRows(context);
    const error=safeError(raw);if(error)return error;
    switch(op){
      case 'ip':{const family=ipFamily(raw);return family?{ok:true,status:'ok',entries:{reachable:true,ipFamily:family}}:malformed();}
      case 'account-info-xml':return parseInfoXml(raw);
      case 'send':{
        if(context.expectedRecipients!==undefined&&context.expectedRecipients!==1)return malformed();
        // Existing Spark REST implementation supports a legacy bare numeric
        // provider ID. Keep the compatibility only for this one-recipient
        // operation, with strict positive signed-Long validation.
        const id=long(raw);
        if(id)return {ok:true,status:'accepted',messageId:id,entries:[{position:0,status:'accepted',messageId:id}]};
        return parseSend(raw,{...context,expectedRecipients:1});
      }
      case 'delivery':return parseDelivery(raw,context);
      case 'receive':return parseReceive(raw,context);
    }
  }catch{return malformed();}
}
