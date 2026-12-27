// Pure provider adapter. This module never performs network I/O.
// Kavenegar REST reference: https://kavenegar.com/rest.html
// Treat the generated URL as secret-bearing; do not log it, its body, or raw
// responses. Caller must enforce authorization, quotas, timeout, response size,
// durable send idempotency, and an HTTPS-only egress policy.
type Connection = {
  api_key?: string;
  username?: string;
  password?: string;
  token?: string;
  line_number?: string;
};
type Fields = Record<string, unknown>;
type Result = { ok: boolean; status: string; entries?: unknown; code?: string; messageId?: string };

type Operation =
  | 'account-info' | 'account-config' | 'send' | 'send-group' | 'lookup'
  | 'delivery' | 'delivery-by-local-id' | 'delivery-by-receptor'
  | 'count-outbox' | 'count-inbox' | 'templates' | 'template';

const operations = new Map<string, Operation>([
  ['account-info','account-info'], ['account_info','account-info'], ['balance','account-info'], ['credit','account-info'], ['test','account-info'], ['test-connection','account-info'],
  ['account-config','account-config'], ['account_config','account-config'], ['config','account-config'],
  ['send','send'], ['send-simple','send'], ['send_simple','send'], ['group','send-group'], ['send-group','send-group'], ['send_group','send-group'], ['sendarray','send-group'],
  ['lookup','lookup'], ['verify','lookup'], ['pattern','lookup'], ['otp','lookup'], ['send-otp','lookup'], ['send_pattern','lookup'], ['send-pattern','lookup'],
  ['delivery','delivery'], ['status','delivery'], ['status-list','delivery'], ['delivery-list','delivery'], ['delivery_status','delivery'], ['delivery_status_list','delivery'],
  ['delivery-by-local-id','delivery-by-local-id'], ['statuslocalmessageid','delivery-by-local-id'],
  ['delivery-by-receptor','delivery-by-receptor'], ['statusbyreceptor','delivery-by-receptor'],
  ['count-outbox','count-outbox'], ['countoutbox','count-outbox'],
  ['count-inbox','count-inbox'], ['countinbox','count-inbox'],
  ['templates','templates'], ['template-list','templates'], ['templatelist','templates'],
  ['template','template'], ['template-get','template'], ['gettemplate','template'],
]);
const paths: Record<Operation, string> = {
  'account-info': 'account/info', 'account-config': 'account/config', send: 'sms/send',
  'send-group': 'sms/sendarray', lookup: 'verify/lookup', delivery: 'sms/status',
  'delivery-by-local-id': 'sms/statuslocalmessageid', 'delivery-by-receptor': 'sms/statusbyreceptor',
  'count-outbox': 'sms/countoutbox', 'count-inbox': 'sms/countinbox',
  templates: 'verify/templatelist', template: 'verify/gettemplate',
};
const DAY = 86_400;
const LONG_MAX = '9223372036854775807';
const bad = (code = 'KAVENEGAR_INVALID_INPUT'): never => { throw new Error(code); };
const isRecord = (value: unknown): value is Fields => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value: Fields, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const operationOf = (operation: string): Operation => operations.get(operation) ?? bad('KAVENEGAR_OPERATION_UNSUPPORTED');

function only(input: Fields, allowed: readonly string[]) {
  if (!isRecord(input) || Object.keys(input).some(key => !allowed.includes(key))) bad();
}

function one(input: Fields, names: readonly string[], required = false): unknown {
  const present = names.filter(name => own(input,name));
  if (present.length > 1 || (required && present.length !== 1)) bad();
  return present.length ? input[present[0]] : undefined;
}

function safeString(value: unknown, pattern: RegExp, max: number): string {
  if (typeof value !== 'string' || value.length > max || !pattern.test(value)) return bad();
  return value;
}

function apiKey(connection: Connection): string {
  // REST API key only; never silently use SOAP username/password.
  // Alphanumeric URL-path-safe key. The credentials are never reflected in errors.
  return safeString(connection.api_key, /^[A-Za-z0-9_-]{8,256}$/, 256);
}

function decimal(value: unknown, positive = true): string | undefined {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value)
    : typeof value === 'string' ? value : undefined;
  if (!text || !/^(?:0|[1-9]\d{0,18})$/.test(text) || (positive && text === '0')) return;
  if (text.length > LONG_MAX.length || (text.length === LONG_MAX.length && text > LONG_MAX)) return;
  return text;
}

function requiredLong(value: unknown, positive = true): string {
  return decimal(value, positive) ?? bad();
}

function int(value: unknown, min: number, max: number): number {
  const num = typeof value === 'number' ? value : typeof value === 'string' && /^(?:0|[1-9]\d{0,9})$/.test(value) ? Number(value) : NaN;
  if (!Number.isSafeInteger(num) || num < min || num > max) bad();
  return num;
}

function when(value: unknown): string {
  return String(int(value, 0, 9_999_999_999));
}

function list(value: unknown, max: number): unknown[] {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [value];
  if (!values.length || values.length > max || values.some(v => v === null || v === undefined || v === '')) bad();
  return values;
}

function recipient(value: unknown): string {
  const v = safeString(value, /^(?:\+|00)?[0-9]{9,17}$/, 19);
  // Normalize Iranian mobile numbers. Reject Iranian fixed lines, which the
  // validation service may convert into paid voice calls even with type=sms.
  const domestic = /^(?:0|98|\+98|0098)?(9\d{9})$/.exec(v);
  if (domestic) return '0' + domestic[1];
  if (/^(?:98|\+98|0098|0)/.test(v) && !/^00(?!98)[1-9]\d{7,14}$/.test(v)) bad();
  if (/^\+[1-9]\d{7,14}$/.test(v)) return '00' + v.slice(1);
  if (/^00[1-9]\d{7,14}$/.test(v)) return v;
  return bad();
}

function sender(value: unknown): string {
  return safeString(value, /^(?:\+)?[0-9]{3,18}$/, 19);
}

function message(value: unknown): string {
  // 1800 is the general SMS limit; the optional 4000-character allowance
  // applies only to verified internal messenger lines, not this core adapter.
  if (typeof value !== 'string' || !value.trim() || value.length > 1800 ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) return bad();
  return value;
}

function tokenValue(value: unknown, spaces: number): string {
  if (typeof value !== 'string' || !value.length || Array.from(value).length > 100 ||
    !/^[\p{L}\p{N}]+(?: [\p{L}\p{N}]+)*$/u.test(value) ||
    value.split(' ').length - 1 > spaces) return bad();
  return value;
}

function templateName(value: unknown): string {
  // Provider documents English names, no underscore or spaces; use a
  // conservative alphabet for this application.
  return safeString(value, /^[A-Za-z0-9-]{1,128}$/, 128);
}

function tagName(value: unknown): string {
  return safeString(value, /^[A-Za-z0-9-]{1,200}$/, 200);
}

const recipientKeys = ['receptor','recipient','recipients','phone','to'] as const;
const messageKeys = ['message','messages','text'] as const;
const senderKeys = ['sender','senders','line_number'] as const;
const idKeys = ['messageid','messageId','messageIds','ids'] as const;
const localKeys = ['localid','localId','localIds','localmessageids'] as const;
const countKeys = ['startdate','enddate','startDate','endDate'] as const;

function range(input: Fields, params: URLSearchParams, maxAge?: number) {
  const start = int(one(input,['startdate','startDate'],true),1,9_999_999_999);
  const endValue = one(input,['enddate','endDate']);
  const end = endValue === undefined ? undefined : int(endValue,1,9_999_999_999);
  if (end !== undefined && (end < start || end - start > DAY)) bad();
  if (maxAge !== undefined && start < Math.floor(Date.now()/1000)-maxAge) bad();
  params.set('startdate',String(start));
  if (end !== undefined) params.set('enddate',String(end));
}

export function buildKavenegarRequest(connection: Connection, operation: string, input: Fields): { url: string; init: RequestInit } {
  const op = operationOf(operation);
  const key = apiKey(connection);
  const params = new URLSearchParams();
  let post = false;

  switch (op) {
    case 'account-info':
    case 'account-config':
      // This is intentionally a GET with exactly no parameters. The account
      // config endpoint is a mutation endpoint whenever parameters are present.
      only(input, []);
      break;
    case 'send': {
      only(input, [...recipientKeys,...messageKeys,...senderKeys,...localKeys,'date','tag','hide']);
      const recipients = list(one(input,recipientKeys,true),200).map(recipient);
      const text = message(one(input,messageKeys,true));
      params.set('receptor',recipients.join(','));
      params.set('message',text);
      const from = one(input,senderKeys) ?? connection.line_number;
      if (from !== undefined && from !== '') params.set('sender',sender(from));
      const ids = one(input,localKeys);
      if (ids !== undefined) {
        const values = list(ids,200).map(v => requiredLong(v));
        if (values.length !== recipients.length || new Set(values).size !== values.length) bad();
        params.set('localid',values.join(','));
      }
      post = true;
      break;
    }
    case 'send-group': {
      only(input, [...recipientKeys,...messageKeys,...senderKeys,...localKeys,'date','tag','hide']);
      const recipients = list(one(input,recipientKeys,true),200).map(recipient);
      const textInput = one(input,messageKeys,true);
      if (!Array.isArray(textInput)) bad();
      const texts = list(textInput,200).map(message);
      const from = one(input,senderKeys);
      const senders = from === undefined
        ? recipients.map(() => sender(connection.line_number))
        : Array.isArray(from) ? list(from,200).map(sender) : recipients.map(() => sender(from));
      if (texts.length !== recipients.length || senders.length !== recipients.length) bad();
      params.set('receptor',JSON.stringify(recipients));
      params.set('sender',JSON.stringify(senders));
      params.set('message',JSON.stringify(texts));
      const ids = one(input,localKeys);
      if (ids !== undefined) {
        // The sendarray reference specifies comma-separated localmessageids,
        // unlike JSON-form arrays for receptor/sender/message.
        const values = list(ids,200).map(v => requiredLong(v));
        if (values.length !== recipients.length || new Set(values).size !== values.length) bad();
        params.set('localmessageids',values.join(','));
      }
      post = true;
      break;
    }
    case 'lookup': {
      only(input, [...recipientKeys,'token','token2','token3','token10','token20','template','template_name','templateName','type','tag']);
      params.set('receptor',recipient(one(input,recipientKeys,true)));
      params.set('template',templateName(one(input,['template','template_name','templateName'],true)));
      params.set('token',tokenValue(one(input,['token'],true),0));
      for (const [name,spaces] of [['token2',0],['token3',0],['token10',5],['token20',8]] as const) {
        if (own(input,name)) params.set(name,tokenValue(input[name],spaces));
      }
      if (own(input,'type') && input.type !== 'sms') bad();
      params.set('type','sms');
      post = true;
      break;
    }
    case 'delivery':
      only(input,idKeys);
      params.set('messageid',list(one(input,idKeys,true),500).map(v=>requiredLong(v)).join(','));
      break;
    case 'delivery-by-local-id':
      only(input,localKeys);
      params.set('localid',list(one(input,localKeys,true),500).map(v=>requiredLong(v)).join(','));
      break;
    case 'delivery-by-receptor':
      only(input,[...recipientKeys,...countKeys]);
      params.set('receptor',recipient(one(input,recipientKeys,true)));
      range(input,params);
      break;
    case 'count-outbox':
      only(input,[...countKeys,'status']);
      range(input,params,3*DAY);
      if (own(input,'status')) {
        const s=int(input.status,1,100);
        if (![1,2,4,5,6,10,11,13,14,100].includes(s)) bad();
        params.set('status',String(s));
      }
      break;
    case 'count-inbox':
      only(input,[...countKeys,'linenumber','line_number','isread']);
      range(input,params,60*DAY);
      {
        const line = one(input,['linenumber','line_number']);
        if (line !== undefined) params.set('linenumber',sender(line));
      }
      if (own(input,'isread')) params.set('isread',String(int(input.isread,0,1)));
      break;
    case 'templates':
      only(input,['page']);
      if (own(input,'page')) params.set('page',String(int(input.page,1,100_000)));
      break;
    case 'template':
      only(input,['id','template_id','templateId']);
      params.set('id',String(int(one(input,['id','template_id','templateId'],true),1,2_147_483_647)));
      break;
  }

  if (post) {
    if (own(input,'date')) params.set('date',when(input.date));
    if (own(input,'tag')) params.set('tag',tagName(input.tag));
    if (own(input,'hide')) params.set('hide',String(int(input.hide,0,1)));
  }
  const url = new URL('https://api.kavenegar.com/v1/' + key + '/' + paths[op] + '.json');
  const headers: Record<string,string> = { Accept:'application/json' };
  const init: RequestInit = { method:post?'POST':'GET',headers,redirect:'error',cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer' };
  if (post) {
    headers['Content-Type']='application/x-www-form-urlencoded;charset=UTF-8';
    init.body=params.toString();
  } else {
    url.search=params.toString();
  }
  return {url:url.href,init};
}

const statusName = (n: number): string => {
  switch(n) {
    case 1:return 'queued';
    case 2:return 'scheduled';
    case 4:case 5:return 'operator-sent';
    case 6:return 'failed';
    case 10:return 'delivered';
    case 11:return 'undelivered';
    case 13:return 'cancelled';
    case 14:return 'blocked';
    case 100:return 'unknown';
    default:return 'unknown';
  }
};

function statusNumber(value: unknown, maximum=999): number | undefined {
  const n=typeof value==='number'?value:typeof value==='string'&&/^[1-9]\d{0,2}$/.test(value)?Number(value):NaN;
  return Number.isSafeInteger(n)&&n>=100&&n<=maximum?n:undefined;
}

function deliveryNumber(value: unknown): number | undefined {
  const n=typeof value==='number'?value:typeof value==='string'&&/^[1-9]\d{0,2}$/.test(value)?Number(value):NaN;
  return Number.isSafeInteger(n)&&n>=1&&n<=999?n:undefined;
}

function projectedDelivery(row: unknown): Fields | undefined {
  if (!isRecord(row)) return;
  const id=decimal(row.messageid);
  const n=deliveryNumber(row.status);
  if (!id || n===undefined) return;
  const result: Fields={messageId:id,status:statusName(n),code:String(n)};
  if (own(row,'localid')) {
    const localId=decimal(row.localid);
    if (!localId) return;
    result.localId=localId;
  }
  if (own(row,'cost')) {
    const cost=decimal(row.cost,false); if (cost===undefined) return;
    result.costRial=cost;
  }
  // No raw recipient/sender, OTP/message contents, provider message, or
  // statustext because all may contain personal data or sensitive values.
  return result;
}

function flag(value: unknown): 'enabled'|'disabled'|undefined {
  if (value===true||value==='true'||value==='enabled') return 'enabled';
  if (value===false||value==='false'||value==='disabled') return 'disabled';
}

function projectedAccountInfo(value: unknown): Fields | undefined {
  if (!isRecord(value)) return;
  const balance=decimal(value.remaincredit,false);
  const expiry=decimal(value.expiredate,false);
  if (balance===undefined || expiry===undefined || (value.type!=='master'&&value.type!=='child')) return;
  return {remaincredit:balance,expiredate:expiry,type:value.type};
}

function projectedAccountConfig(value: unknown): Fields | undefined {
  if (!isRecord(value)) return;
  const debug=flag(value.debugmode), retry=flag(value.resendfailed), minCredit=decimal(value.mincreditalarm,false);
  if (!debug||!retry||minCredit===undefined||(value.apilogs!=='enabled'&&value.apilogs!=='disabled'&&value.apilogs!=='justfaults')) return;
  return {
    apilogs:value.apilogs,debugmode:debug,resendfailed:retry,
    mincreditalarm:minCredit,defaultsenderConfigured:typeof value.defaultsender==='string'&&value.defaultsender.trim().length>0
  };
}

function projectedTemplate(value: unknown): Fields | undefined {
  if (!isRecord(value)) return;
  const id=decimal(value.id ?? value.templateid);
  if (!id || typeof value.name!=='string' || !/^[A-Za-z0-9-]{1,128}$/.test(value.name)) return;
  if ((value.approvalStatus!=='Approved'&&value.approvalStatus!=='PendingReview'&&value.approvalStatus!=='Rejected')) return;
  const p:Fields={id,name:value.name,approvalStatus:value.approvalStatus};
  if (value.sendPriority==='SMS'||value.sendPriority==='Call') p.sendPriority=value.sendPriority;
  // Do not return template text, source URL/name, or sending line.
  return p;
}

function projectedCount(value: unknown, outgoing: boolean): Fields | undefined {
  if (!isRecord(value)) return;
  const names=outgoing?['startdate','enddate','sumcount','sumpart','cost']:['startdate','enddate','sumcount'];
  const result: Fields={};
  for (const name of names) {
    const v=decimal(value[name],false);
    if (v===undefined) return;
    result[name]=v;
  }
  return result;
}

function failed(code:string,status='rejected'): Result {return {ok:false,status,code};}
const malformed=()=>failed('KAVENEGAR_RESPONSE_INVALID','unknown');

export function parseKavenegarResult(operation:string,status:number,body:unknown): Result {
  let op:Operation; try {op=operationOf(operation);} catch {return failed('KAVENEGAR_OPERATION_UNSUPPORTED');}
  const http=statusNumber(status,599);
  // HTTP status and application envelope must both agree. A parse failure or
  // timeout must not be interpreted as a known failed send: charge/delivery
  // may already have occurred. No raw provider error strings are surfaced.
  const result=isRecord(body)&&isRecord(body.return)?statusNumber(body.return.status):undefined;
  if (http!==200) {
    const code=String(result!==undefined&&result!==200?result:http??0);
    return failed(code,http===undefined||[408,409,429,500,502,503,504].includes(http)||http>=500?'unknown':'rejected');
  }
  if (result===undefined) return malformed();
  if (result!==200) return failed(String(result),[402,409,429,451,500,502,503,504].includes(result)?'unknown':'rejected');
  if (!isRecord(body)) return malformed();
  const raw=body.entries;
  if (op==='account-info'||op==='account-config') {
    const p=op==='account-info'?projectedAccountInfo(raw):projectedAccountConfig(raw);
    return p?{ok:true,status:'ok',entries:p}:malformed();
  }
  if (op==='templates'||op==='template') {
    if (op==='template') {
      const p=projectedTemplate(raw);
      return p?{ok:true,status:'ok',entries:p}:malformed();
    }
    if (!Array.isArray(raw)||raw.length>200) return malformed();
    const out=raw.map(projectedTemplate); if (out.some(v=>!v)) return malformed();
    // List is deliberately limited to approved, usable template metadata.
    return {ok:true,status:'ok',entries:out.filter(v=>v?.approvalStatus==='Approved')};
  }
  if (op==='count-outbox'||op==='count-inbox') {
    const rows=Array.isArray(raw)?raw:[raw];
    if (rows.length!==1) return malformed();
    const p=projectedCount(rows[0],op==='count-outbox');
    return p?{ok:true,status:'ok',entries:p}:malformed();
  }
  const isSend=op==='send'||op==='send-group'||op==='lookup';
  if (!Array.isArray(raw)||raw.length>(isSend?200:500)||(isSend&&raw.length===0)) return malformed();
  const out=raw.map(projectedDelivery);
  if (out.some(v=>!v)) return malformed();
  const entries=out as Fields[];
  const knownAccepted=entries.every(v=>['queued','scheduled','operator-sent','delivered'].includes(String(v.status)));
  const messageId=entries.length===1 ? String(entries[0].messageId):undefined;
  if (isSend) {
    if (!knownAccepted) {
      // Mixed vendor results are intentionally not retryable as a whole.
      return {ok:false,status:'unknown',code:'KAVENEGAR_SEND_OUTCOME',entries,...(messageId?{messageId}:{})};
    }
    return {ok:true,status:'accepted',entries,...(messageId?{messageId}:{})};
  }
  return {ok:true,status:entries.length===1?String(entries[0].status):'ok',entries,...(messageId?{messageId}:{})};
}
