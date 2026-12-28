import { useRef,useState } from "react";
import { supabase } from "../../lib/supabase";
import { inp } from "./types";
import { getSmsConnection } from "./connectionCatalog";
type Action="connection"|"balance"|"send"|"delivery"|"profile"|"lines"|"templates"|"price";
const labels:Record<string,string>={accepted:"درخواست پذیرفته شد (به معنی تحویل نیست)",delivered:"تحویل به مقصد تأیید شد",pending:"در انتظار تحویل",queued:"در صف",scheduled:"زمان‌بندی شده",carrier:"تحویل به اپراتور",sent:"ارسال به اپراتور",reachable:"درگاه در دسترس است؛ اعتبارنامه تأیید نشده",connected:"اتصال برقرار",ok:"موفق",success:"موفق",blocked:"مسدود",blacklist:"شماره در فهرست مسدود",failed:"ناموفق",undelivered:"تحویل ناموفق",not_delivered:"تحویل ناموفق",unknown:"نتیجه نامشخص؛ ارسال را تکرار نکنید",uncertain:"نتیجه نامشخص؛ ارسال را تکرار نکنید",rejected:"درخواست رد شد"};
const errors:Record<string,string>={MFA_REQUIRED:"ارسال آزمایشی به نشست تأییدشده با MFA نیاز دارد.",ACCESS:"دسترسی مدیر امنیت لازم است.",RATE_LIMIT:"محدودیت درخواست؛ چند ثانیه صبر کنید.",RECEIPT_NOT_AVAILABLE:"شناسه از ارسال آزمایشی همین حساب و اتصال نیست.",PROVIDER_NOT_CONFIGURED:"این اتصال هنوز پیکربندی نشده.",SMS_PROVIDER_CONFIG_INVALID:"آدرس یا تنظیمات اتصال نامعتبر است.",SMS_PROVIDER_CONFIG_OR_INPUT_INVALID:"تنظیمات یا ورودی نامعتبر است.",SMS_PROVIDER_OUTCOME_UNKNOWN:"نتیجه درخواست نامشخص است؛ بدون بررسی مجدد ارسال نکنید.",SMS_OPERATION_UNSUPPORTED:"این روش در نسخه فعلی این عملیات را ندارد.",RECORD_UNAVAILABLE:"ثبت نتیجه ممکن نشد؛ ارسال مجدد نکنید.",UNAVAILABLE:"سرویس موقتاً در دسترس نیست."};
export function ProviderTools({provider}:{provider:{id:string;title:string;provider_type:string}}){
  const [phone,setPhone]=useState("");
  const [message,setMessage]=useState("این یک پیامک آزمایشی از سامانه اسپارک است.");
  const [receipt,setReceipt]=useState("");
  const [busy,setBusy]=useState<Action|null>(null);
  const [result,setResult]=useState<Record<string,unknown>|null>(null);
  const [attempt,setAttempt]=useState<{id:string;phone:string;message:string}|null>(null);
  const lock=useRef(false);
  const method=getSmsConnection(provider.provider_type);
  if(!method)return null;
  const normal=(v:string)=>v.trim().replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632));
  async function run(action:Action){
    if(lock.current)return;
    const destination=normal(phone);
    let sendAttempt=attempt;
    if(action==="send"){
      if(!/^09\d{9}$/.test(destination)||!message.trim()||message.length>1600){setResult({code:"INVALID",status:"rejected"});return;}
      if(sendAttempt&&(sendAttempt.phone!==destination||sendAttempt.message!==message)){setResult({status:"unknown",code:"RECORD_UNAVAILABLE"});return;}
      if(!sendAttempt){
        if(!window.confirm(`یک پیامک واقعی از اتصال «${provider.title}» به «${destination}» ارسال می‌شود و ممکن است هزینه داشته باشد. متن: ${message}\nتأیید می‌کنید؟`))return;
        sendAttempt={id:crypto.randomUUID(),phone:destination,message};setAttempt(sendAttempt);
      }
    }
    if(action==="delivery"&&!/^\d{1,20}$/.test(receipt.trim())){setResult({code:"RECEIPT_NOT_AVAILABLE"});return;}
    lock.current=true;setBusy(action);setResult(null);
    try{
      const {data:{session}}=await supabase.auth.getSession();
      if(!session){setResult({code:"ACCESS"});return;}
      const payload={action,providerId:provider.id,requestId:action==="send"?sendAttempt!.id:crypto.randomUUID(),...(action==="send"?{phone:sendAttempt!.phone,message:sendAttempt!.message,confirm:true}:action==="delivery"?{messageId:receipt.trim()}:{})};
      const response=await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/send-sms?provider_test=1`,{
        method:"POST",headers:{"Content-Type":"application/json","Authorization":`Bearer ${session.access_token}`,"Apikey":import.meta.env.VITE_SUPABASE_ANON_KEY},body:JSON.stringify(payload),signal:AbortSignal.timeout(20000),cache:"no-store"
      });
      const value=await response.json();
      setResult(value);
      if(action==="send"&&value.ok===true&&typeof value.messageId==="string"){setReceipt(value.messageId);}
    }catch{setResult({status:"unknown",code:"SMS_PROVIDER_OUTCOME_UNKNOWN"});}
    finally{lock.current=false;setBusy(null);}
  }
  const actionButtons:[Action,string][]=[["connection","تست اتصال"]];
  if(method.type!=="najva_v2")actionButtons.push(["balance","اعتبار حساب"]);
  if(method.type==="faraz_rest"||method.type==="kavenegar_rest")actionButtons.push(["profile","اطلاعات و تنظیمات حساب"]);
  if(method.type==="rest"||method.type==="fara_rest")actionButtons.push(["lines","خطوط حساب"]);
  if(["rest","faraz_rest","meli_rest","kavenegar_rest"].includes(method.type))actionButtons.push(["templates","الگوها"]);
  if(method.type==="fara_rest")actionButtons.push(["price","تعرفه پایه"]);
  return <section className="space-y-4 rounded-2xl border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 p-4 sm:p-5">
    <div><h4 className="font-semibold text-gray-800 dark:text-white">ابزارهای اتصال {method.label} · {method.method}</h4>
    <p className="text-xs text-gray-500 mt-1">تست اتصال پیامکی ارسال نمی‌کند. نتایج فقط شامل اطلاعات مجاز و کدهای وضعیت‌اند. امکانات تکمیلی هر شرکت پس از اعتبارسنجی قرارداد فعال می‌شوند.</p></div>
    <div className="flex flex-wrap gap-2">{actionButtons.map(([action,title])=><button type="button" className="px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 text-sm text-gray-700 dark:text-gray-200 disabled:opacity-50" key={action} disabled={!!busy} onClick={()=>void run(action)}>{busy===action?"در حال بررسی…":title}</button>)}</div>
    <div className="grid gap-3 md:grid-cols-2 border-t border-gray-100 dark:border-gray-700 pt-3">
      <label className="text-xs text-gray-600 dark:text-gray-300">شماره آزمایشی<input className={inp} dir="ltr" inputMode="tel" value={phone} disabled={!!busy||!!attempt} onChange={e=>setPhone(e.target.value)} placeholder="09xxxxxxxxx" /></label>
      <label className="text-xs text-gray-600 dark:text-gray-300">متن پیام<textarea className={inp} value={message} maxLength={1600} disabled={!!busy||!!attempt} onChange={e=>setMessage(e.target.value)} /></label>
      <button type="button" className="bg-green-600 text-white rounded-xl px-4 py-2 text-sm disabled:opacity-50" disabled={!!busy} onClick={()=>void run("send")}>{busy==="send"?"در حال ارسال…":attempt?"بررسی نتیجه ارسال قبلی":"ارسال آزمایشی با تأیید"}</button>
      {attempt&&<button type="button" className="text-sm text-amber-600 dark:text-amber-400" disabled={!!busy} onClick={()=>{if(window.confirm("ارسال آزمایشی جدید ممکن است پیام تکراری ایجاد کند؛ فقط پس از بررسی پیام قبلی ادامه دهید.")){setAttempt(null);setResult(null);}}}>شروع آزمایش جدید</button>}
    </div>
    <div className="border-t border-gray-100 dark:border-gray-700 pt-3 flex flex-wrap items-end gap-2">
      <label className="flex-1 min-w-[180px] text-xs text-gray-600 dark:text-gray-300">شناسه ارسال آزمایشی<input className={inp} dir="ltr" value={receipt} onChange={e=>setReceipt(e.target.value)} /></label>
      <button type="button" className="border border-gray-200 dark:border-gray-600 rounded-xl px-4 py-2 text-sm" disabled={!!busy||!receipt} onClick={()=>void run("delivery")}>بررسی Delivery</button>
    </div>
    {result&&<div role="status" className="rounded-xl bg-gray-50 dark:bg-gray-900 p-3 space-y-2 break-words">
      <p className="text-sm font-semibold text-gray-800 dark:text-gray-100">{labels[String(result.status)]||String(result.status||"نتیجه")}</p>
      {result.code&&<p className="text-xs text-amber-700 dark:text-amber-300">{errors[String(result.code)]||"کد وضعیت ارائه‌دهنده: "+String(result.code)}</p>}
      {result.messageId&&<p className="text-xs">شناسه پیام: <bdi>{String(result.messageId)}</bdi></p>}
      {result.entries!==undefined&&<pre dir="ltr" className="text-xs whitespace-pre-wrap overflow-auto max-h-56">{JSON.stringify(result.entries,null,2)}</pre>}
    </div>}
  </section>;
}
