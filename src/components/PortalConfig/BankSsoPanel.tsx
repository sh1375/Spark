import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { KeyRound, ShieldCheck, RefreshCw, Copy } from 'lucide-react';
import toast from 'react-hot-toast';
import { configTheme } from './configTheme';

type IdentityMode = 'personnel' | 'subject';
type Status = { ready: boolean; enabled: boolean; configured: boolean; issuer:string|null; client_id:string|null; callback:string|null; identity_mode:IdentityMode; claim_name:string; identity_scope:string };
type Action = 'test' | 'save' | 'enable' | 'disable' | 'link' | 'unlink';
const {field,primary,secondary}=configTheme;

export default function BankSsoPanel() {
  const [status,setStatus] = useState<Status|null>(null), [error,setError] = useState(false);
  const [issuer,setIssuer] = useState(''), [clientId,setClientId] = useState(''), [secret,setSecret] = useState('');
  const [mode,setMode] = useState<IdentityMode>('subject'), [claim,setClaim] = useState('employee_id'), [scope,setScope] = useState(''), [approved,setApproved] = useState(false);
  const [subject,setSubject] = useState(''), [userId,setUserId] = useState(''), [busy,setBusy] = useState<Action|null>(null);
  const [testResult,setTestResult] = useState<'ok'|'failed'|null>(null);
  const invoke = async(body:Record<string,unknown>) => {
    const result = await supabase.functions.invoke('bank-sso-admin',{body});
    if(result.error) throw new Error('SSO_REQUEST_FAILED');
    return result.data;
  };
  const refresh = async() => {
    try {
      const next = await invoke({action:'status'}) as Status;
      setStatus(next);setIssuer(next.issuer||'');setClientId(next.client_id||'');
      setMode(next.identity_mode==='personnel'?'personnel':'subject');
      setClaim(next.identity_mode==='personnel'?(next.claim_name||'employee_id'):'employee_id');
      setScope(next.identity_scope||'');setApproved(next.configured&&next.identity_mode==='personnel');setError(false);
    } catch {setError(true);}
  };
  useEffect(()=>{void refresh();},[]);
  const sameProvider = issuer.trim()===(status?.issuer||'') && clientId.trim()===(status?.client_id||'');
  const sameIdentity = mode===status?.identity_mode && (mode==='subject'||claim.trim()===status?.claim_name) && scope.trim()===(status?.identity_scope||'');
  const connectionReady = Boolean(issuer.trim()&&clientId.trim());
  const canKeepSecret = sameProvider && status?.configured;
  const canSave = connectionReady && Boolean(secret||canKeepSecret) && (mode==='subject'||Boolean(claim.trim()&&approved));
  const canMap = Boolean(status?.configured&&sameProvider&&sameIdentity);
  const updateEndpoint=(setter:(v:string)=>void,value:string)=>{setter(value);setTestResult(null);};
  async function act(action:Action) {
    setBusy(action);
    try {
      const body:Record<string,unknown>={action};
      if(action==='test'||action==='save'||action==='enable'){body.issuer=issuer.trim();body.client_id=clientId.trim();}
      if(action==='save'||action==='enable'){body.secret=secret;body.identity_mode=mode;body.claim_name=mode==='subject'?'sub':claim.trim();body.identity_scope=scope.trim();body.claim_authoritative=mode==='subject'||approved;}
      if(action==='link'){body.subject=subject;body.user_id=userId;body.identity_mode=mode;}
      if(action==='unlink'){body.user_id=userId;body.identity_mode=mode;}
      const result=await invoke(body);
      if(result?.ok!==true)throw new Error('SSO_REQUEST_FAILED');
      if(action==='test'){setTestResult('ok');return;}
      toast.success(action==='save'?'تنظیمات ذخیره شد؛ SSO هنوز غیرفعال است':action==='enable'?'ورود سازمانی فعال شد':action==='disable'?'ورود سازمانی غیرفعال شد':'نگاشت حساب به‌روز شد');
      setSubject('');setUserId('');await refresh();
    } catch {
      if(action==='test')setTestResult('failed');
      else toast.error('درخواست انجام نشد. دسترسی مدیر امنیت، MFA، اطلاعات و اتصال سازمانی را بررسی کنید.');
    } finally {if(action==='save'||action==='enable')setSecret('');setBusy(null);}
  }
  return <section dir="rtl" aria-label="ورود یکپارچه سازمانی" className={configTheme.card}><div className={configTheme.body}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className={configTheme.title+" flex items-center gap-2 min-w-0"}><ShieldCheck className="w-5 h-5 text-blue-600"/>ورود یکپارچه سازمانی (SSO)</div>
      <span className={status?.enabled?'text-emerald-600':'text-gray-500'}>{status?.enabled?'فعال':'غیرفعال'}</span>
      <button type="button" className={secondary} disabled={!!busy} onClick={()=>void refresh()} aria-label="بررسی مجدد وضعیت"><RefreshCw className="w-4 h-4"/></button>
    </div>
    <p className={configTheme.muted}>Skoruba / IdentityServer4 • OpenID Connect + OAuth 2.0 • Authorization Code + PKCE</p>
    <div className="rounded-xl border border-blue-100 bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-700 dark:border-blue-900/40 dark:bg-blue-900/20 dark:text-blue-300">ورود SSO پس از احراز هویت سازمانی همچنان نیازمند MFA داخلی اسپارک است. تغییر این بخش، ورود معمولی را غیرفعال نمی‌کند.</div>
    {error&&<p role="alert" className="text-sm text-red-600">خواندن وضعیت ممکن نشد. دسترسی مدیر امنیت یا سرویس احراز هویت را بررسی کنید.</p>}
    {status&&!status.ready&&<p className="text-sm text-amber-600">زیرساخت داخلی SSO آماده نیست. پس از آماده‌سازی سرویس سرور، همه مشخصات اتصال همین‌جا قابل ثبت هستند.</p>}
    {status?.ready&&<>
      <div className="grid gap-3 md:grid-cols-2">
        <div><label className={configTheme.label+" block mb-1"} htmlFor="spark-bank-issuer">آدرس Issuer سازمان</label><input id="spark-bank-issuer" type="url" required maxLength={2048} className={field} dir="ltr" value={issuer} onChange={e=>updateEndpoint(setIssuer,e.target.value)} placeholder="https://sso.example.org" autoComplete="off" disabled={status.enabled||!!busy}/></div>
        <div><label className={configTheme.label+" block mb-1"} htmlFor="spark-bank-client">Client ID</label><input id="spark-bank-client" required maxLength={255} className={field} dir="ltr" value={clientId} onChange={e=>updateEndpoint(setClientId,e.target.value)} placeholder="spark" autoComplete="off" disabled={status.enabled||!!busy}/></div>
      </div>
      {status.enabled&&<p className="text-xs text-gray-500">برای تغییر Issuer یا Client ID ابتدا ورود یکپارچه را غیرفعال کنید.</p>}
      <div className={configTheme.panel+" p-3 min-w-0"}>
        <label className={configTheme.label+" block mb-1"}>Redirect URI (ثبت در SSO بانک)</label>
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2"><code dir="ltr" className="min-w-0 flex-1 break-all text-left text-xs">{status.callback}</code><button type="button" className={secondary} disabled={!status.callback} onClick={async()=>{try{await navigator.clipboard.writeText(status.callback||'');toast.success('آدرس کپی شد');}catch{toast.error('کپی ممکن نشد');}}} aria-label="کپی آدرس بازگشت"><Copy className="w-4 h-4"/></button></div>
      </div>
      <label className={configTheme.label+" block"} htmlFor="spark-bank-secret"><KeyRound className="inline w-4 h-4 ml-1"/>Client Secret</label>
      <input id="spark-bank-secret" className={field} type="password" dir="ltr" autoComplete="new-password" value={secret} onChange={e=>setSecret(e.target.value)} placeholder={canKeepSecret?'خالی = حفظ رمز قبلی':'رمز محرمانه دریافتی از بانک'} maxLength={4096}/>
      <label className={configTheme.label+" block"} htmlFor="spark-bank-identity">روش تطبیق هویت</label>
      <select id="spark-bank-identity" className={field} value={mode} onChange={e=>{setMode(e.target.value==='personnel'?'personnel':'subject');setApproved(false);setSubject('');}}><option value="subject">شناسه یکتای SSO (sub)</option><option value="personnel">کد پرسنلی تأییدشده</option></select>
      {mode==='personnel'&&<><label className={configTheme.label+" block"} htmlFor="spark-bank-claim">نام Claim کد پرسنلی</label><input id="spark-bank-claim" className={field} dir="ltr" value={claim} list="spark-bank-claims" onChange={e=>{setClaim(e.target.value);setApproved(false);}}/><datalist id="spark-bank-claims"><option value="employee_id"/><option value="employee_number"/><option value="personnel_code"/><option value="personnel_id"/></datalist><label className="flex items-start gap-2 text-xs"><input type="checkbox" checked={approved} onChange={e=>setApproved(e.target.checked)}/>تأیید می‌کنم Claim انتخابی توسط بانک کنترل می‌شود و کد پرسنلی یکتا و غیرقابل‌تغییر توسط کاربر است.</label></>}
      <label className={configTheme.label+" block"} htmlFor="spark-bank-scope">Scope هویتی اضافی (اختیاری)</label><input id="spark-bank-scope" className={field} dir="ltr" value={scope} onChange={e=>setScope(e.target.value)} placeholder="employee"/>
      {testResult&&<p role="status" className={testResult==='ok'?'text-xs text-emerald-600':'text-xs text-red-600'}>{testResult==='ok'?'اتصال HTTPS و سازگاری OIDC تأیید شد. اعتبار Client Secret با ورود واقعی سازمانی مشخص می‌شود.':'اتصال یا قابلیت‌های OIDC تأیید نشد. آدرس، گواهی و دسترسی شبکه را بررسی کنید.'}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} disabled={!!busy||!connectionReady} onClick={()=>void act('test')}>{busy==='test'?'در حال بررسی...':'تست اتصال OIDC'}</button>
        {!status.enabled&&<button type="button" className={secondary} disabled={!!busy||!canSave} onClick={()=>void act('save')}>ذخیره بدون فعال‌سازی</button>}
        <button type="button" className={primary} disabled={!!busy||!canSave} onClick={()=>void act('enable')}>{status.enabled?'ذخیره و فعال‌سازی مجدد':'ذخیره و فعال‌سازی'}</button>
        <button type="button" className={secondary} disabled={!!busy||!status.enabled} onClick={()=>void act('disable')}>غیرفعال‌کردن ورود جدید</button>
      </div>
      <div className="border-t pt-4 dark:border-gray-700 space-y-2">
        <h4 className="font-semibold text-sm">نگاشت حساب سازمانی</h4>
        <p className="text-xs text-gray-500">{mode==='personnel'?'کد پرسنلی معتبر را پس از تطبیق با مرجع HR برای حساب موجود تأیید کنید. فیلد قابل ویرایش پروفایل ملاک نیست؛ بعد از نخستین ورود، شناسه sub بانک نیز به همین حساب مقید می‌شود.':'شناسه یکتای معتبر (sub) از SSO بانک را به حساب موجود اسپارک وصل کنید. تطبیق خودکار ایمیل، ایجاد حساب و نقش‌دهی خارجی مجاز نیست.'}</p>
        {!canMap&&<p className="text-xs text-amber-600">برای مدیریت نگاشت، ابتدا تنظیمات روش تطبیق را ذخیره کنید.</p>}
        <label htmlFor="bank-sso-user" className="text-sm">UUID حساب موجود اسپارک</label><input id="bank-sso-user" className={field} dir="ltr" value={userId} onChange={e=>setUserId(e.target.value)} autoComplete="off" disabled={!canMap}/>
        <label htmlFor="bank-sso-subject" className="text-sm">{mode==='personnel'?'کد پرسنلی (ارقام انگلیسی، حفظ صفر ابتدایی)':'شناسه Subject بانک'}</label><input id="bank-sso-subject" className={field} dir="ltr" autoComplete="off" value={subject} onChange={e=>setSubject(e.target.value)} disabled={!canMap}/>
        <div className="flex flex-wrap gap-2"><button type="button" className={primary} disabled={!!busy||!canMap||!subject||!userId} onClick={()=>void act('link')}>اتصال حساب</button><button type="button" className={secondary} disabled={!!busy||!canMap||!userId} onClick={()=>void act('unlink')}>لغو نگاشت</button></div>
      </div>
    </>}
  </div></section>;
}
