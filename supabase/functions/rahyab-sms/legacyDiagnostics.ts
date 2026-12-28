import { parseRahyabResult } from "../_shared/smsProviders/rahyab.ts";

// Error details may contain arbitrary text and data echoed by the upstream.
// Classify into fixed diagnostics instead of trying to guess all secret formats.
export function legacyRahyabError(value?: unknown, status?: number): string | undefined {
  if(value === undefined && status === undefined) return undefined;
  if(typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599)
    return "خطای ارتباط با سرویس رهیاب (HTTP " + status + ")";
  const lower = typeof value === "string" ? value.toLowerCase() : "";
  if (lower.includes("timeout") || lower.includes("زمان‌بر")) return "مهلت اتصال به سرویس رهیاب به پایان رسید";
  if (lower.includes("authentication") || lower.includes("username or password") || lower.includes("password is empty") || lower.includes("username is empty")) return "احراز هویت سرویس رهیاب ناموفق بود";
  if (lower.includes("authorization") || lower.includes("ip not registered") || lower.includes("ip is invalid")) return "دسترسی به سرویس رهیاب مجاز نیست؛ تنظیمات IP و مجوز سرویس را بررسی کنید";
  if (lower.includes("credit") && (lower.includes("not enough") || lower.includes("insufficient"))) return "اعتبار پنل پیامک کافی نیست";
  if (lower.includes("blacklist") || lower.includes("blocked")) return "سرویس رهیاب گیرنده را نپذیرفت";
  if (lower.includes("mobile") && (lower.includes("format") || lower.includes("prefix"))) return "فرمت شماره گیرنده نامعتبر است";
  if (lower.includes("max requests") || lower.includes("rate limit")) return "محدودیت تعداد درخواست سرویس رهیاب";
  if (lower.includes("sms_origin_not_allowed") || lower.includes("sms_https_required")) return "نشانی امن سرویس رهیاب مجاز نیست";
  return "درخواست سرویس رهیاب ناموفق بود";
}
// Show request structure, never the entered credential, line, recipient,
// message, IDs, cursor or unknown field values.
export function legacySoapDiagnosticFields(params: Record<string,string>): Record<string,string> {
  const keys = ["uUsername","uPassword","uNumber","uCellphones","uMessage","uFarsi","uTopic","uFlash","uUDH","uLastRowID","uReturnIDs"];
  const flags = new Set(["uFarsi","uTopic","uFlash"]);
  const safe:Record<string,string>={};
  for(const key of keys) if(Object.hasOwn(params,key)){
    const value=params[key];
    safe[key]=flags.has(key)&&(value==="true"||value==="false")?value:"[redacted]";
  }
  return safe;
}
export function legacySoapDiagnosticUrl(value:string):string {
  try {
    const url=new URL(value);
    if(url.protocol!=="https:"||url.username||url.password)return "[configured endpoint]";
    return url.origin+(url.pathname==="/WebService/SMS.asmx"?url.pathname:"/[configured endpoint]");
  } catch {return "[configured endpoint]";}
}
const esc=(x:unknown)=>String(x??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
export function publicLegacyAccountXml(raw:unknown,status:number) {
  const parsed=parseRahyabResult("account-info-xml",status,raw);
  if(!parsed.ok||!parsed.entries||typeof parsed.entries!=="object")return null;
  const x=parsed.entries as {creditType:string;credit:string;active:boolean;expireDate:string;pricing:{provider:string;unicodePrice:string;nonUnicodePrice:string}[];shortCodeCount:number};
  // Compatibility: the legacy UI can still expand an XML summary. This is
  // a new allowlisted projection, not the original provider response.
  const pricing=x.pricing.map(p=>"<Provider><Name>"+esc(p.provider)+"</Name><UnicodePrice>"+esc(p.unicodePrice)+"</UnicodePrice><NonUnicodePrice>"+esc(p.nonUnicodePrice)+"</NonUnicodePrice></Provider>").join("");
  const rawXml="<UserAllInformation><UserInfo><CreditType>"+esc(x.creditType)+"</CreditType><Credit>"+esc(x.credit)+"</Credit><Active>"+(x.active?"1":"0")+"</Active><ExpireDate>"+esc(x.expireDate)+"</ExpireDate></UserInfo><PriceInfo>"+pricing+"</PriceInfo><ShortCodeCount>"+x.shortCodeCount+"</ShortCodeCount></UserAllInformation>";
  return { credit:x.credit, expireDate:x.expireDate, rawXml, result:"اطلاعات حساب دریافت شد" };
}
