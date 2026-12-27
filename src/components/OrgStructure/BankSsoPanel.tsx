import { useEffect,useState } from 'react';
import { supabase } from '../../lib/supabase';
import { KeyRound,ShieldCheck } from 'lucide-react';
import toast from 'react-hot-toast';
type Status={ready:boolean;enabled:boolean;configured:boolean;issuer:string|null;client_id:string|null;callback:string|null;identity_mode:"personnel"|"subject";claim_name:string;identity_scope:string};
const field='w-full px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm';
export default function BankSsoPanel(){
 const [mode,setMode]=useState<"subject"|"personnel">("subject"),[claim,setClaim]=useState("employee_id"),[scope,setScope]=useState(""),[approved,setApproved]=useState(false);
 const [status,setStatus]=useState<Status|null>(null),[secret,setSecret]=useState(''),[subject,setSubject]=useState(''),[userId,setUserId]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(false);
 const invoke=async(body:Record<string,unknown>)=>{
  const result=await supabase.functions.invoke('bank-sso-admin',{body});
  if(result.error)throw new Error('SSO_REQUEST_FAILED');
  return result.data;
 };
 const refresh=async()=>{try{const next=await invoke({action:'status'});setStatus(next);setMode(next.identity_mode==='personnel'?'personnel':'subject');setClaim(next.identity_mode==='personnel'?(next.claim_name||'employee_id'):'employee_id');setScope(next.identity_scope||'');setApproved(next.enabled&&next.identity_mode==='personnel');setError(false);}catch{setError(true);}};
 useEffect(()=>{void refresh();},[]);
 async function act(action:'enable'|'disable'|'link'|'unlink'){
  setBusy(true);
  try{
   const body:Record<string,unknown>={action};
   if(action==='enable'){body.secret=secret;body.identity_mode=mode;body.claim_name=mode==='subject'?'sub':claim.trim();body.identity_scope=scope.trim();body.claim_authoritative=mode==='subject'||approved;}
   if(action==='link'){body.subject=subject;body.user_id=userId;body.identity_mode=mode;}
   if(action==='unlink'){body.user_id=userId;body.identity_mode=mode;}
   const result=await invoke(body);
   if(result?.ok!==true)throw new Error('SSO_REQUEST_FAILED');
   toast.success(action==='enable'?'ورود سازمانی فعال شد':action==='disable'?'ورود سازمانی غیرفعال شد':'نگاشت حساب به‌روز شد');
   setSubject('');setUserId('');
  }catch{toast.error('درخواست انجام نشد. دسترسی مدیر امنیت، MFA و اتصال سازمانی را بررسی کنید.');}
  finally{setSecret('');setBusy(false);void refresh();}
 }
 return <div dir="rtl" className="p-5 space-y-4">
  <div className="flex items-center justify-between"><div className="font-semibold flex items-center gap-2"><ShieldCheck className="w-5 h-5 text-blue-600"/>ورود یکپارچه سازمانی</div><span className={status?.enabled?'text-emerald-600':'text-gray-500'}>{status?.enabled?'فعال':'غیرفعال'}</span></div>
  <p className="text-sm text-gray-500">Skoruba / IdentityServer4 • OpenID Connect + OAuth 2.0 • Authorization Code + PKCE</p>
  {error&&<p role="alert" className="text-sm text-red-600">خواندن وضعیت ممکن نشد. دسترسی مدیر امنیت یا سرویس احراز هویت را بررسی کنید.</p>}
  {status&&!status.ready&&<p className="text-sm text-amber-600">ابتدا آدرس Issuer، شناسه کلاینت و کلید رمزنگاری اختصاصی را در پیکربندی سرور ثبت کنید. ورود فعلی تغییر نمی‌کند.</p>}
  {status?.ready&&<>
   <dl className="grid gap-2 text-sm"><div><dt className="text-gray-500">Issuer سازمان</dt><dd dir="ltr" className="break-all text-left">{status.issuer}</dd></div><div><dt className="text-gray-500">Client ID</dt><dd dir="ltr" className="break-all text-left">{status.client_id}</dd></div><div><dt className="text-gray-500">Redirect URI (ثبت در SSO بانک)</dt><dd dir="ltr" className="break-all text-left">{status.callback}</dd></div></dl>
   <label className="block text-sm" htmlFor="spark-bank-identity">روش تطبیق هویت</label>
   <select id="spark-bank-identity" className={field} value={mode} onChange={e=>{setMode(e.target.value==="personnel"?"personnel":"subject");setApproved(false);setSubject("");}}><option value="subject">شناسه یکتای SSO (sub)</option><option value="personnel">کد پرسنلی تأییدشده</option></select>
   {mode==="personnel"&&<><label className="block text-sm" htmlFor="spark-bank-claim">نام Claim کد پرسنلی</label><input id="spark-bank-claim" className={field} dir="ltr" value={claim} list="spark-bank-claims" onChange={e=>{setClaim(e.target.value);setApproved(false);}}/><datalist id="spark-bank-claims"><option value="employee_id"/><option value="employee_number"/><option value="personnel_code"/><option value="personnel_id"/><option value="sub"/></datalist><label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={approved} onChange={e=>setApproved(e.target.checked)}/>تأیید می‌کنم Claim انتخابی توسط بانک کنترل می‌شود و کد پرسنلی یکتا و غیرقابل‌تغییر توسط کاربر است.</label></>}
   <label className="block text-sm" htmlFor="spark-bank-scope">Scope هویتی اضافی (اختیاری)</label><input id="spark-bank-scope" className={field} dir="ltr" value={scope} onChange={e=>setScope(e.target.value)} placeholder="profile / employee"/>
   <label className="block text-sm" htmlFor="spark-bank-secret"><KeyRound className="inline w-4 h-4 ml-1"/>Client Secret</label>
   <input id="spark-bank-secret" className={field} type="password" dir="ltr" autoComplete="new-password" value={secret} onChange={e=>setSecret(e.target.value)} placeholder={status.configured?'خالی = حفظ رمز قبلی':'رمز محرمانه دریافتی از بانک'}/>
   <div className="flex flex-wrap gap-2"><button type="button" className="px-4 py-2 bg-blue-600 text-white rounded-xl disabled:opacity-50" disabled={busy||(!secret&&!status.configured)||(mode==="personnel"&&(!claim.trim()||!approved))} onClick={()=>void act('enable')}>{status.enabled?'ذخیره و فعال‌سازی مجدد':'ذخیره و فعال‌سازی'}</button><button type="button" className="px-4 py-2 rounded-xl border disabled:opacity-50" disabled={busy||!status.enabled} onClick={()=>void act('disable')}>غیرفعال‌کردن ورود جدید</button></div>
   <div className="border-t pt-4 dark:border-gray-700 space-y-2"><h5 className="font-semibold text-sm">نگاشت حساب سازمانی</h5><p className="text-xs text-gray-500">{mode==="personnel"?"کد پرسنلی معتبر را پس از تطبیق با مرجع HR برای حساب موجود تأیید کنید. فیلد قابل ویرایش پروفایل ملاک نیست؛ بعد از نخستین ورود، شناسه sub بانک نیز به همین حساب مقید می‌شود.":"شناسه یکتای معتبر (sub) از SSO بانک را به حساب موجود اسپارک وصل کنید. تطبیق خودکار ایمیل، ایجاد حساب و نقش‌دهی خارجی مجاز نیست."}</p>
    <label htmlFor="bank-sso-user" className="text-sm">UUID حساب موجود اسپارک</label><input id="bank-sso-user" className={field} dir="ltr" value={userId} onChange={e=>setUserId(e.target.value)} autoComplete="off"/>
    <label htmlFor="bank-sso-subject" className="text-sm">{mode==="personnel"?"کد پرسنلی (ارقام انگلیسی، حفظ صفر ابتدایی)":"شناسه Subject بانک"}</label><input id="bank-sso-subject" className={field} dir="ltr" autoComplete="off" value={subject} onChange={e=>setSubject(e.target.value)}/>
    <div className="flex gap-2"><button type="button" className="px-4 py-2 rounded-xl bg-blue-600 text-white disabled:opacity-50" disabled={busy||!subject||!userId} onClick={()=>void act('link')}>اتصال حساب</button><button type="button" className="px-4 py-2 rounded-xl border disabled:opacity-50" disabled={busy||!userId} onClick={()=>void act('unlink')}>لغو نگاشت</button></div>
   </div>
  </>}
 </div>;
}
