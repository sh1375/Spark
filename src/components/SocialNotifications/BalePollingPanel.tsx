import { useState,useEffect,useCallback } from 'react';
import { Radio,RefreshCw } from 'lucide-react';
import { configTheme as t } from '../PortalConfig/configTheme';
import { callProxy } from './callProxy';
type Status={enabled:boolean;gateway_ready:boolean;last_status:string;last_success:string|null;last_attempt:string|null;busy:boolean};
const labels:Record<string,string>={disabled:'غیرفعال',pending:'منتظر اولین نوبت دریافت',ready:'آخرین بررسی موفق',provider_unavailable:'API بله موقتاً در دسترس نیست',blocked_webhook:'وب‌هوک در بله ثبت شده؛ دریافت مستقیم متوقف است',gateway_active:'درگاه امن وب‌هوک فعال است',invalid_response:'پاسخ دریافتی معتبر نیست',processing_error:'پردازش محلی ناموفق؛ نوبت بعد دوباره بررسی می‌شود',unavailable:'سرویس دریافت مستقیم آماده نیست',busy:'در حال پردازش یا انتظار نوبت بعد'};
export function BalePollingPanel({ready}:{ready:boolean}){
 const [status,setStatus]=useState<Status|null>(null);
 const [busy,setBusy]=useState(false);
 const [notice,setNotice]=useState('');
 const load=useCallback(async()=>{
  if(!ready)return;
  try{const r=await callProxy('bale','getPollingStatus');if(r?.ok!==true)throw Error(r?.description||'خواندن وضعیت ناموفق است.');setStatus(r.result);}
  catch(e){setStatus(null);setNotice(e instanceof Error?e.message:'خواندن وضعیت ناموفق است.');}
 },[ready]);
 useEffect(()=>{void load();},[load]);
 async function act(enabled?:boolean){
  if(!ready||busy||!status)return;
  if(enabled===true&&!window.confirm('دریافت مستقیم پیام‌های بازو فعال می‌شود. هیچ وب‌هوک ثبت‌شده‌ای حذف نمی‌شود. فعال شود؟'))return;
  if(enabled===false&&!window.confirm('دریافت مستقیم پیام‌های جدید متوقف می‌شود. اتصال‌های قبلی حذف نمی‌شوند. ادامه؟'))return;
  setBusy(true);setNotice('');
  try{
   const r=await callProxy('bale',enabled===undefined?'runPollingNow':'setPollingEnabled',enabled===undefined?{}:{enabled});
   if(r?.ok!==true)throw Error(r?.description||'عملیات ناموفق است.');
   setNotice(enabled===undefined?(labels[r.result?.state]||'وضعیت دریافت بررسی شد.'):(enabled?'دریافت مستقیم فعال شد. نوبت دریافت از سرور اجرا می‌شود.':'دریافت مستقیم متوقف شد.'));
   await load();
  }catch(e){setNotice(e instanceof Error?e.message:'عملیات ناموفق است.');}
  finally{setBusy(false);}
 }
 return <div dir="rtl" className={t.card}>
  <div className={t.header}><Radio className="w-4 h-4 text-violet-500"/><p className={t.title}>دریافت مستقیم امن از بله (Polling)</p></div>
  <div className={t.body}>
   <p className={t.muted}>در صورتی که درگاه احرازشده وب‌هوک در دسترس نباشد، سرور می‌تواند با توکن ذخیره‌شده و ارتباط HTTPS خروجی، پیام‌های جدید را در نوبت‌های زمان‌بندی‌شده دریافت کند. هیچ وب‌هوکی خودکار حذف یا تغییر نمی‌کند.</p>
   <p className={t.muted}>پیش‌فرض خاموش است؛ فقط برای بازوی فعال بدون وب‌هوک ثبت‌شده. اتصال حساب از طریق پیوند یک‌بارمصرف فعلی انجام می‌شود.</p>
   {!ready&&<p className={t.muted}>ابتدا تنظیمات بازوی فعال و توکن را ذخیره کنید.</p>}
   {status&&<div className={t.panel} aria-live="polite">
    <strong className={t.label}>{status.enabled?'دریافت مستقیم فعال':'دریافت مستقیم غیرفعال'} · {labels[status.last_status]||'نامشخص'}</strong>
    <p className={t.muted}>آخرین بررسی موفق: {status.last_success?new Date(status.last_success).toLocaleString('fa-IR'):'هنوز تأیید نشده'}</p>
    {status.last_attempt&&<p className={t.muted}>آخرین تلاش: {new Date(status.last_attempt).toLocaleString('fa-IR')}</p>}
    {status.gateway_ready&&<p className={t.muted}>درگاه امن وب‌هوک فعال است؛ دریافت مستقیم مجاز نیست.</p>}
   </div>}
   <div className="flex flex-col sm:flex-row gap-2">
    <button className={t.secondary} type="button" disabled={!ready||busy} onClick={()=>void load()}><RefreshCw className="w-3.5 h-3.5"/>وضعیت دریافت</button>
    <button className={t.primary} type="button" disabled={!ready||busy||!status||status.gateway_ready||status.enabled} onClick={()=>void act(true)}>فعال‌سازی دریافت مستقیم</button>
    <button className={t.secondary} type="button" disabled={!ready||busy||!status?.enabled||status.gateway_ready} onClick={()=>void act()}>دریافت و بررسی اکنون</button>
    <button className={t.danger} type="button" disabled={!ready||busy||!status?.enabled} onClick={()=>void act(false)}>توقف دریافت</button>
   </div>
   {notice&&<p className={t.muted} role="status">{notice}</p>}
  </div>
 </div>;
}
