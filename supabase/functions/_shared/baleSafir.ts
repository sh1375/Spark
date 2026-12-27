// Safir v3: only the documented, fixed provider endpoint receives credentials.
export const SAFIR_SEND_URL = "https://safir.bale.ai/api/v3/send_message";
export const SAFIR_UPLOAD_URL = "https://safir.bale.ai/api/v3/upload_file";
export const SAFIR_BATCH_LIMIT = 20;
export const SAFIR_UPLOAD_LIMIT = 5 * 1024 * 1024;
export const SAFIR_UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const SAFIR_FILE_ID = /^[A-Za-z0-9_.:-]{1,512}$/;
export type Recipient = { phone_number: string; request_id: string };
export type MessageMode = "message" | "otp" | "template";
export type SafirMessageData = {
  message?: { text?: string; file_id?: string; copy_text?: string; reply_markup?: { inline_keyboard: Array<Array<Record<string, unknown>>> } };
  otp_message?: { otp: string };
  template_message?: { template_id: string; text_fields: Record<string, string> };
  is_secure?: boolean;
};
export type SafirDraft = { recipients: Recipient[]; message_data: SafirMessageData };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: readonly string[]) => Object.keys(v).every(k => allowed.includes(k));
const str = (v: unknown, max: number, min = 1): v is string =>
  typeof v === "string" && v.length >= min && v.length <= max && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v);
export function safirPhone(v: unknown): string | null {
  if (typeof v !== "string") return null;
  let n = v.trim().replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632));
  if (/^09\d{9}$/.test(n)) n="98"+n.slice(1);
  if (n.startsWith("+98")) n=n.slice(1);
  return /^989\d{9}$/.test(n)?n:null;
}
export function safirBotId(v: unknown): number | null {
  if (typeof v === "string" && /^[1-9]\d{0,15}$/.test(v)) v=Number(v);
  return typeof v==="number"&&Number.isSafeInteger(v)&&v>0?v:null;
}
function safeHttps(v: unknown): string | null {
  if(!str(v,2048)||/[\s\x00-\x1f]/.test(v))return null;
  try { const u=new URL(v); return u.protocol==="https:"&&u.hostname&&!u.username&&!u.password?u.href:null; } catch{return null;}
}
export function parseSafirDraft(value: unknown): SafirDraft | null {
  if(!object(value)||!keys(value,["recipients","message_data"])||!Array.isArray(value.recipients)||!value.recipients.length||value.recipients.length>SAFIR_BATCH_LIMIT||!object(value.message_data))return null;
  const recipients:Recipient[]=[];
  const pids=new Set<string>(), phones=new Set<string>();
  for(const entry of value.recipients){
    if(!object(entry)||!keys(entry,["phone_number","request_id"]))return null;
    const phone=safirPhone(entry.phone_number), id=entry.request_id;
    if(!phone||typeof id!=="string"||!SAFIR_UUID.test(id)||pids.has(id.toLowerCase())||phones.has(phone))return null;
    pids.add(id.toLowerCase());phones.add(phone);recipients.push({phone_number:phone,request_id:id.toLowerCase()});
  }
  const m=value.message_data;
  if(!keys(m,["message","otp_message","template_message","is_secure"])||
      ["message","otp_message","template_message"].filter(k=>Object.prototype.hasOwnProperty.call(m,k)).length!==1||
      (m.is_secure!==undefined&&typeof m.is_secure!=="boolean"))return null;
  const out:SafirMessageData={};
  if(m.is_secure===true)out.is_secure=true;
  if(m.otp_message!==undefined){
    if(recipients.length!==1||!object(m.otp_message)||!keys(m.otp_message,["otp"])||typeof m.otp_message.otp!=="string"||!/^\d{4,10}$/.test(m.otp_message.otp))return null;
    out.otp_message={otp:m.otp_message.otp};
  }else if(m.template_message!==undefined){
    const t=m.template_message;
    if(!object(t)||!keys(t,["template_id","text_fields"])||!str(t.template_id,128)||!SAFIR_FILE_ID.test(t.template_id)||!object(t.text_fields)||Object.keys(t.text_fields).length>16)return null;
    const fields:Record<string,string>=Object.create(null);
    for(const [k,v] of Object.entries(t.text_fields)){
      if(!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)||["__proto__","prototype","constructor"].includes(k)||!str(v,500,0))return null;
      fields[k]=v;
    }
    out.template_message={template_id:t.template_id,text_fields:fields};
  }else {
    const t=m.message;
    if(!object(t)||!keys(t,["text","file_id","copy_text","reply_markup"]))return null;
    const msg:NonNullable<SafirMessageData["message"]>={};
    if(t.text!==undefined){if(!str(t.text,4000))return null;msg.text=t.text;}
    if(t.file_id!==undefined){if(typeof t.file_id!=="string"||!SAFIR_FILE_ID.test(t.file_id))return null;msg.file_id=t.file_id;}
    if(t.copy_text!==undefined){if(!str(t.copy_text,500))return null;msg.copy_text=t.copy_text;}
    if(!msg.text&&!msg.file_id)return null;
    if(t.reply_markup!==undefined){
      if(!object(t.reply_markup)||!keys(t.reply_markup,["inline_keyboard"])||!Array.isArray(t.reply_markup.inline_keyboard)||!t.reply_markup.inline_keyboard.length||t.reply_markup.inline_keyboard.length>5)return null;
      const rows:Array<Array<Record<string,unknown>>>=[];
      for(const row of t.reply_markup.inline_keyboard){
        if(!Array.isArray(row)||!row.length||row.length>3)return null;
        const buttons:Array<Record<string,unknown>>=[];
        for(const b of row){
          if(!object(b)||!keys(b,["text","url","web_app","copy_text"])||!str(b.text,80)||["url","web_app","copy_text"].filter(k=>Object.prototype.hasOwnProperty.call(b,k)).length!==1)return null;
          if(b.url!==undefined){const url=safeHttps(b.url);if(!url)return null;buttons.push({text:b.text,url});}
          else if(b.web_app!==undefined){if(!object(b.web_app)||!keys(b.web_app,["url"]))return null;const url=safeHttps(b.web_app.url);if(!url)return null;buttons.push({text:b.text,web_app:{url}});}
          else {if(!str(b.copy_text,500))return null;buttons.push({text:b.text,copy_text:b.copy_text});}
        }
        rows.push(buttons);
      }
      msg.reply_markup={inline_keyboard:rows};
    }
    out.message=msg;
  }
  return {recipients,message_data:out};
}
export function safirPayload(bot_id:number, recipient:Recipient, message_data:SafirMessageData) {
  return {request_id:recipient.request_id,bot_id,phone_number:recipient.phone_number,message_data};
}
const knownCodes = new Set([2,3,4,8,17,20,21]);
export type SafirResult={state:"sent"|"uploaded"|"rejected"|"uncertain";provider_id?:string;provider_code?:number};
export function safirResult(raw: unknown, status: number, kind:"send"|"upload"): SafirResult{
  if(!object(raw))return {state:"uncertain"};
  // Never reflect provider descriptions (they may contain credentials, phone numbers or message data).
  const errors = Array.isArray(raw.error_data)?raw.error_data:raw.error_data==null?[]:[raw.error_data];
  if(raw.error!=null)errors.push(raw.error);
  if(errors.length){
    const first=errors[0]; const code=object(first)?first.code:undefined;
    return {state:typeof code==="number"&&knownCodes.has(code)&&code!==2?"rejected":"uncertain",...(typeof code==="number"&&knownCodes.has(code)?{provider_code:code}:{})};
  }
  if(status<200||status>=300)return {state:status===401||status===403?"rejected":"uncertain"};
  const id=kind==="send"?raw.message_id:raw.file_id;
  if(typeof id!=="string"||!SAFIR_FILE_ID.test(id))return {state:"uncertain"};
  return {state:kind==="send"?"sent":"uploaded",provider_id:id};
}
export async function safirFingerprint(key:string, value:unknown):Promise<string>{
  const bytes=new TextEncoder();
  const k=await crypto.subtle.importKey("raw",bytes.encode(key),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const mac=await crypto.subtle.sign("HMAC",k,bytes.encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(mac),v=>v.toString(16).padStart(2,"0")).join("");
}
