// Narrow Bale administrator API surface. No raw proxy, URL file fetching or bulk operations.
const readOnly = ["getMe", "getWebhookInfo", "getMyCommands", "getMyName", "getMyDescription", "getMyShortDescription"];
const fields = {"sendPhoto":"photo","sendVideo":"video","sendAudio":"audio","sendDocument":"document","sendVoice":"voice"} as const;
export const BALE_ADMIN_METHODS = new Set([...readOnly, "setWebhook", "deleteWebhook", "getUpdates", "sendMessage", "setMyCommands", "setMyName", "setMyDescription", "setMyShortDescription", ...Object.keys(fields)]);
export const BALE_EXTRA_METHODS = new Set([...readOnly.slice(2), "setMyCommands", "setMyName", "setMyDescription", "setMyShortDescription", ...Object.keys(fields)]);
type Obj = Record<string, unknown>;
const object = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const keys = (v: Obj, allowed: string[]) => Object.keys(v).every(k => allowed.includes(k));
const str = (v: unknown, min: number, max: number): v is string => typeof v === "string" && Array.from(v).length >= min && Array.from(v).length <= max && !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(v);
function chatId(v: unknown) {
  if (typeof v === "number") return Number.isSafeInteger(v) && v !== 0;
  if (typeof v !== "string") return false;
  return (/^-?[1-9]\d{0,15}$/.test(v) && Number.isSafeInteger(Number(v))) || /^@[A-Za-z0-9_]{2,64}$/.test(v);
}
function safeInlineMarkup(v: unknown) {
  if (!object(v) || !keys(v, ["inline_keyboard"]) || !Array.isArray(v.inline_keyboard) || v.inline_keyboard.length > 4 || !v.inline_keyboard.length) return false;
  return v.inline_keyboard.every(row => Array.isArray(row) && row.length > 0 && row.length <= 3 && row.every(button => {
    if (!object(button) || !keys(button, ["text", "url", "copy_text", "style", "disabled"]) || !str(button.text,1,64)) return false;
    if (button.style !== undefined && !["primary","success","danger"].includes(String(button.style))) return false;
    if (["url","copy_text","disabled"].filter(name=>button[name] !== undefined).length !== 1) return false;
    if (button.url !== undefined) {
      if (!str(button.url,1,1024)) return false;
      try { const u = new URL(button.url); return u.protocol === "https:" && !u.username && !u.password; } catch { return false; }
    }
    if (button.copy_text !== undefined) return object(button.copy_text) && keys(button.copy_text,["text"]) && str(button.copy_text.text,1,256);
    return object(button.disabled) && !Object.keys(button.disabled).length;
  }));
}
function commands(v: unknown): v is Obj[] {
  return Array.isArray(v) && v.length <= 20 && v.every(c => object(c) && keys(c,["command","description"]) && typeof c.command === "string" && /^[A-Za-z0-9_]{2,32}$/.test(c.command) && str(c.description,1,256)) && new Set(v.map(c => c.command)).size === v.length;
}
export function normalizeBaleAdminParams(method: string, value: unknown): Obj | null {
  const p = value ?? {};
  if (!BALE_ADMIN_METHODS.has(method) || !object(p)) return null;
  if (readOnly.includes(method) || method === "deleteWebhook") return Object.keys(p).length === 0 ? {} : null;
  // Never acknowledge old updates or accept arbitrary offsets. Diagnostic only.
  if (method === "getUpdates") return Object.keys(p).length === 0 ? {limit:20,timeout:0} : null;
  if (method === "setWebhook") return keys(p,["url"]) && str(p.url,1,2048) ? {url:p.url} : null;
  if (method === "setMyCommands") return keys(p, ["commands"]) && commands(p.commands) ? {commands:p.commands} : null;
  const profiles: Record<string,[string,number,number]> = {setMyName:["name",1,64], setMyDescription:["description",0,512], setMyShortDescription:["short_description",0,255]};
  const profileField = profiles[method];
  if (profileField) { const [f,min,max] = profileField; return keys(p,[f]) && str(p[f],min,max) ? {[f]:p[f]} : null; }
  const mediaField = fields[method as keyof typeof fields];
  if (!chatId(p.chat_id)) return null;
  if (method === "sendMessage") {
    if (!keys(p,["chat_id","text","reply_markup"]) || !str(p.text,1,4096) || !p.text.trim()) return null;
    if (p.reply_markup !== undefined && !safeInlineMarkup(p.reply_markup)) return null;
    return {chat_id:p.chat_id,text:p.text,...(p.reply_markup === undefined ? {} : {reply_markup:p.reply_markup})};
  }
  if (mediaField) {
    // Bale file IDs only. No arbitrary URL / attach:// references.
    if (!keys(p,["chat_id",mediaField,"caption"]) || typeof p[mediaField] !== "string" || !/^[A-Za-z0-9_=-]{1,512}$/.test(p[mediaField] as string)) return null;
    if (p.caption !== undefined && !str(p.caption,0,1024)) return null;
    return {chat_id:p.chat_id,[mediaField]:p[mediaField],...(p.caption === undefined ? {} : {caption:p.caption})};
  }
  return null;
}
export function projectBaleAdminResult(method: string, value: unknown): unknown | null {
  if (method === "getUpdates") {
    if (!Array.isArray(value)) return null;
    return value.slice(0,20).flatMap(u => {
      if (!object(u)) return [];
      const msg = object(u.message) ? u.message : object(u.edited_message) ? u.edited_message : null;
      const chat = msg && object(msg.chat) ? msg.chat : null;
      if (!chat || !chatId(chat.id) || !["private","group","channel","supergroup"].includes(String(chat.type))) return [];
      // Only conversation identifier/type; never message text, contact, location, nonce or sender.
      return [{message:{chat:{id:chat.id,type:chat.type}}}];
    });
  }
  if (method === "getMyCommands") return commands(value) ? value.map(c=>({command:c.command,description:c.description})) : null;
  if (method === "getMe") {
    if (!object(value) || typeof value.id !== "number" || !Number.isSafeInteger(value.id) || value.is_bot !== true) return null;
    return {id:value.id,is_bot:true,first_name:str(value.first_name,0,256)?value.first_name:"",username:typeof value.username==="string"&&/^[A-Za-z0-9_]{1,64}$/.test(value.username)?value.username:"",has_main_web_app:value.has_main_web_app===true,can_join_groups:value.can_join_groups===true,has_topics_enabled:value.has_topics_enabled===true};
  }
  const profiles: Record<string,string> = {getMyName:"name",getMyDescription:"description",getMyShortDescription:"short_description"};
  const profileField = profiles[method];
  if (profileField) return object(value) && str(value[profileField],0,512) ? {[profileField]:value[profileField]} : null;
  if (method.startsWith("setMy") || method === "setWebhook" || method === "deleteWebhook") return value === true ? true : null;
  if (method === "sendMessage" || method in fields) return object(value)&&Number.isSafeInteger(value.message_id)?{message_id:value.message_id}:null;
  return null;
}
export async function readBoundedJson(message: Request | Response, maxBytes: number): Promise<unknown> {
  const declared = message.headers.get("content-length");
  if (declared !== null && Number(declared) > maxBytes) { await message.body?.cancel().catch(()=>undefined); throw Error("BODY_TOO_LARGE"); }
  if (!message.body) throw Error("NO_BODY");
  const reader = message.body.getReader();
  const decoder = new TextDecoder("utf-8",{fatal:true});
  let bytes=0, text="";
  try {
    while (true) { const chunk=await reader.read(); if (chunk.done) break; bytes+=chunk.value.byteLength; if (bytes>maxBytes) throw Error("BODY_TOO_LARGE"); text+=decoder.decode(chunk.value,{stream:true}); }
    return JSON.parse(text+decoder.decode());
  } catch(e) { await reader.cancel().catch(()=>undefined); throw e; } finally { reader.releaseLock(); }
}
