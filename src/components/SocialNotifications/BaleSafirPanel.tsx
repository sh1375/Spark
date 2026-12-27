import { useEffect, useRef, useState } from 'react';
import { Send, RefreshCw, ShieldCheck, FileUp, FileText } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { configTheme as t } from '../PortalConfig/configTheme';
import { SAFIR_BATCH_LIMIT, SAFIR_UPLOAD_LIMIT, parseSafirDraft, safirPhone, safirBotId, type SafirDraft, type MessageMode } from '../../../supabase/functions/_shared/baleSafir';
import { accept, canonical, extension, metadata, messages as attachmentMessages } from '../../../supabase/functions/_shared/chatPolicy';

type Status={ready:boolean;enabled:boolean;configured:boolean;bot_id:number|null;revision:number;updated_at:string};
type Result={request_id:string;state:string;provider_id?:string|null;provider_code?:number|null};
const errors:Record<string,string>={ACCESS:'فقط مدیر امنیت مجاز است.',MFA_REQUIRED:'برای این عملیات باید با احراز هویت دومرحله‌ای وارد شوید.',INVALID:'اطلاعات واردشده معتبر نیست یا شناسه فایل متعلق به این نشست تنظیمات نیست.',UNAVAILABLE:'سرویس تنظیمات سفیر آماده نیست؛ نصب تابع سرور را بررسی کنید.',DISABLED:'ابتدا سفیر را فعال کنید.',STALE:'تنظیمات تغییر کرده است. وضعیت را دوباره بارگذاری کنید.',QUOTA:'سهمیه ارسال تکمیل شده است. کمی صبر کنید.',ATTACHMENTS_DISABLED:'طبق سیاست امنیتی سامانه، ارسال این پیوست مجاز نیست.',SCANNER:attachmentMessages.SCANNER,FORMAT:attachmentMessages.FORMAT,MALWARE:attachmentMessages.MALWARE,CONTENT:attachmentMessages.CONTENT,SCAN_LIMIT:attachmentMessages.SCAN_LIMIT,ARCHIVE_CONTENT:attachmentMessages.ARCHIVE_CONTENT,ENCRYPTED_CONTENT:attachmentMessages.ENCRYPTED_CONTENT,SIZE_OR_TYPE:'حداکثر حجم یا نوع فایل مجاز نیست.'};
const providerErrors:Record<number,string>={2:'اختلال داخلی بله؛ نتیجه تحویل نامشخص است',3:'محدودیت تعداد ارسال در بله',4:'ورودی نامعتبر',8:'شماره نامعتبر',17:'مخاطب حساب بله ندارد',20:'اعتبار پنل کسب‌وکار کافی نیست',21:'سقف تعداد مخاطبین بازو تکمیل شده است'};
async function invoke(body:Record<string,unknown>,route='bale-safir-admin',file?:Blob){
  const r=await supabase.functions.invoke(route,{body:file??body,...(file?{headers:{'Content-Type':file.type}}:{})});
  if(r.error){
    const context=(r.error as {context?:Response}).context;
    const failure=context instanceof Response?await context.clone().json().catch(()=>null):null;
    throw new Error(errors[String(failure?.error)]||'ارتباط با سرویس برقرار نشد. اگر درخواست ارسال کرده‌اید، برای بررسی مجدد از همان پیش‌نمایش استفاده کنید.');
  }
  return r.data;
}
function resultLabel(r:Result){
  if(r.provider_code&&providerErrors[r.provider_code])return providerErrors[r.provider_code];
  if(r.state==='sent')return 'پذیرفته‌شده توسط بله (تحویل یا مشاهده توسط مخاطب تأیید نشده)';
  if(r.state==='uploaded')return 'فایل در سفیر بارگذاری شد';
  if(r.state==='rejected')return 'درخواست رد شد';
  return 'نتیجه نامشخص؛ ارسال خودکار مجدد انجام نمی‌شود';
}

export function BaleSafirPanel(){
  const [status,setStatus]=useState<Status|null>(null),[busy,setBusy]=useState(''),[notice,setNotice]=useState(''),[error,setError]=useState('');
  const [bot,setBot]=useState(''),[key,setKey]=useState('');
  const [phones,setPhones]=useState(''),[mode,setMode]=useState<MessageMode>('message'),[message,setMessage]=useState(''),[otp,setOtp]=useState(''),[template,setTemplate]=useState(''),[fields,setFields]=useState('');
  const [secure,setSecure]=useState(false),[copy,setCopy]=useState(''),[buttonText,setButtonText]=useState(''),[buttonKind,setButtonKind]=useState('url'),[buttonValue,setButtonValue]=useState('');
  const [file,setFile]=useState<File|null>(null),[fileId,setFileId]=useState(''),[uploadConfirm,setUploadConfirm]=useState(false),uploadId=useRef('');
  const [preview,setPreview]=useState<{draft:SafirDraft;revision:number}|null>(null),[confirmed,setConfirmed]=useState(false),[results,setResults]=useState<Result[]>([]);
  const pending=!!busy;
  function invalidate(){setPreview(null);setConfirmed(false);setResults([]);}
  function edit<T>(set:(v:T)=>void,value:T){set(value);invalidate();}
  function resetResult(){invalidate();setOtp('');setNotice('برای درخواست جدید، پیش‌نمایش جدید بسازید.');}
  async function refresh(){
    setBusy('status');
    try{const s=await invoke({action:'status'}) as Status;if(!s?.ready)throw new Error(errors.UNAVAILABLE);setStatus(s);setBot(s.bot_id?String(s.bot_id):'');setKey('');if(status?.revision!==s.revision){invalidate();setFileId('');setFile(null);uploadId.current='';setUploadConfirm(false);}setError('');}
    catch(e){setStatus(null);setError((e as Error).message);}
    finally{setBusy('');}
  }
  useEffect(()=>{void refresh();},[]);
  const canSave=Boolean(safirBotId(bot)&&(key.trim()||status?.configured));
  const stable=bot.trim()===(status?.bot_id?String(status.bot_id):'')&&!key.trim();
  async function configure(action:'save'|'enable'|'disable'){
    setBusy(action);setError('');setNotice('');
    try{
      const data:Record<string,unknown>={action};
      if(action==='save'){data.bot_id=bot.trim();if(key.trim())data.api_key=key.trim();}
      const s=await invoke(data) as Status;
      if(!s?.ready)throw new Error(errors.UNAVAILABLE);
      setStatus(s);setBot(s.bot_id?String(s.bot_id):'');setKey('');
      invalidate();setFileId('');setFile(null);uploadId.current='';setUploadConfirm(false);
      setNotice(action==='save'?'تنظیمات ثبت و ارسال غیرفعال شد. برای استفاده، سرویس را فعال کنید.':action==='enable'?'سفیر فعال شد؛ هیچ پیامی خودکار ارسال نشد.':'سفیر غیرفعال شد؛ عملیات شروع‌شده ممکن است تکمیل شود.');
    }catch(e){setError((e as Error).message);}finally{setKey('');setBusy('');}
  }
  function draftForPreview(){
    const numbers=phones.split(/[\s,،;؛]+/).filter(Boolean).map(safirPhone);
    if(!numbers.length||numbers.some(x=>x===null)||new Set(numbers).size!==numbers.length)throw new Error('شماره‌های معتبر و غیرتکراری وارد کنید.');
    const recipients=numbers.map(phone_number=>({phone_number,request_id:crypto.randomUUID()}));
    const message_data:Record<string,unknown>={is_secure:secure};
    if(mode==='otp')message_data.otp_message={otp};
    else if(mode==='template'){
      const text_fields:Record<string,string>=Object.create(null);
      for(const row of fields.split(/\r?\n/).filter(x=>x.trim())){
        const pos=row.indexOf('=');if(pos<1)throw new Error('هر فیلد قالب را به شکل name=value در یک خط بنویسید.');
        const name=row.slice(0,pos).trim();
        if(Object.prototype.hasOwnProperty.call(text_fields,name))throw new Error('نام فیلد تکراری است.');
        text_fields[name]=row.slice(pos+1);
      }
      message_data.template_message={template_id:template.trim(),text_fields};
    }else{
      const msg:Record<string,unknown>={};
      if(message.trim())msg.text=message;
      if(fileId)msg.file_id=fileId;
      if(copy.trim())msg.copy_text=copy;
      if(buttonText.trim()||buttonValue.trim()){
        const btn:Record<string,unknown>={text:buttonText};
        if(buttonKind==='web_app')btn.web_app={url:buttonValue};
        else btn[buttonKind==='copy_text'?'copy_text':'url']=buttonValue;
        msg.reply_markup={inline_keyboard:[[btn]]};
      }
      message_data.message=msg;
    }
    const result=parseSafirDraft({recipients,message_data});
    if(!result)throw new Error('نوع پیام، فیلدها، لینک HTTPS و سقف گیرندگان را بررسی کنید؛ پیام رمز یک‌بارمصرف فقط به یک شماره ارسال می‌شود.');
    return result;
  }
  async function makePreview(){
    setBusy('preview');setError('');setNotice('');setConfirmed(false);
    try{
      if(!status)throw new Error(errors.UNAVAILABLE);
      const draft=draftForPreview();const r=await invoke({action:'preview',draft});
      if(r?.ok!==true)throw new Error(errors.INVALID);
      setPreview({draft,revision:status.revision});setResults([]);setNotice('ساختار پیام معتبر است؛ هنوز هیچ درخواستی برای بله ارسال نشده است.');
    }catch(e){setPreview(null);setError((e as Error).message);}finally{setBusy('');}
  }
  async function send(){
    if(!preview||!confirmed||!status?.enabled||!stable||preview.revision!==status.revision)return;
    setBusy('send');setError('');setNotice('');
    try{
      const r=await invoke({action:'send',draft:preview.draft,revision:preview.revision,confirm:true});
      if(!Array.isArray(r?.results))throw new Error(errors.UNAVAILABLE);
      setResults(r.results);
      setNotice('نتیجه هر درخواست در پایین نمایش داده شده است. پذیرش توسط بله به معنای تحویل قطعی یا خواندن پیام نیست.');
    }catch(e){setError((e as Error).message);}finally{setBusy('');}
  }
  async function upload(){
    if(!file||!status?.enabled||!stable||!uploadConfirm||!uploadId.current)return;
    setBusy('upload');setError('');setNotice('');
    try{
      const type=canonical(file.name,file.type);
      if(file.size>SAFIR_UPLOAD_LIMIT||metadata(file.name,type,file.size))throw new Error(errors.SIZE_OR_TYPE);
      const query=new URLSearchParams({upload:'1',confirm:'1',revision:String(status.revision),size:String(file.size),ext:extension(file.name),request_id:uploadId.current});
      const result=await invoke({},'bale-safir-admin?'+query.toString(),file.slice(0,file.size,type)) as Result;
      if(result.state!=='uploaded'||!result.provider_id)throw new Error(resultLabel(result));
      setFileId(result.provider_id);setUploadConfirm(false);invalidate();setNotice('فایل پس از بررسی امنیتی در سفیر بارگذاری شد. می‌توانید آن را به پیام خود اضافه کنید.');
    }catch(e){setError((e as Error).message);}finally{setBusy('');}
  }
  return <section dir="rtl" aria-label="سامانه ارسال پیام سفیر بله" className={t.card}>
    <header className={t.header}><ShieldCheck className="w-5 h-5 text-violet-600"/><h3 className={t.title}>سفیر بله (ارسال پیام با شماره موبایل)</h3><span className={status?.enabled?'text-xs font-semibold text-emerald-600':'text-xs text-slate-500'}>{status?.enabled?'فعال':'غیرفعال'}</span><button type="button" className={t.secondary} disabled={pending} onClick={()=>void refresh()}><RefreshCw className="w-4 h-4"/>بررسی مجدد</button></header>
    <div className={t.body}>
      <p className={t.muted}>API v3 سفیر مستقل از بازوی معمولی بله است. شناسه عددی بازو و کلید دسترسی را از پنل کسب‌وکار دریافت کنید. <a className="text-violet-600 underline dark:text-violet-400" href="https://docs.bale.ai/safir" target="_blank" rel="noopener noreferrer">مستندات رسمی</a> · <a className="text-violet-600 underline dark:text-violet-400" href="https://business.bale.ai" target="_blank" rel="noopener noreferrer">پنل کسب‌وکار</a></p>
      {status?.ready&&<><div className="grid gap-3 md:grid-cols-2">
        <label className={t.label}>شناسه عددی بازو (Bot ID)<input className={t.field} dir="ltr" inputMode="numeric" value={bot} onChange={e=>{setBot(e.target.value);invalidate();}} maxLength={16} disabled={pending} autoComplete="off"/></label>
        <label className={t.label}>کلید API سفیر<input type="password" dir="ltr" className={t.field} value={key} onChange={e=>{setKey(e.target.value);invalidate();}} maxLength={4096} placeholder={status.configured?'خالی = حفظ کلید فعلی':'API Access Key'} autoComplete="new-password" disabled={pending}/></label>
      </div>
      <p className={t.muted}>{status.configured?'کلید در مخزن رمزنگاری‌شده ثبت شده و قابل مشاهده نیست.':'کلید هنوز تعریف نشده است.'} آزمون واقعی اعتبار کلید فقط با درخواست ارسال یا بارگذاری ممکن است؛ بررسی تنظیمات به معنی اتصال موفق نیست.</p>
      <div className="flex flex-wrap gap-2"><button type="button" className={t.secondary} disabled={pending||!canSave} onClick={()=>void configure('save')}>ذخیره بدون فعال‌سازی</button><button type="button" className={t.primary} disabled={pending||!status.configured||!stable||status.enabled} onClick={()=>void configure('enable')}>فعال‌سازی سفیر</button><button type="button" className={t.danger} disabled={pending||!status.enabled} onClick={()=>void configure('disable')}>توقف ارسال جدید</button></div>
      <div className={t.panel+' space-y-3'}>
        <h4 className={t.title+' flex items-center gap-2'}><FileUp className="w-4 h-4"/>بارگذاری رسانه در سفیر</h4>
        <p className={t.muted}>فقط فایل محلیِ انتخاب‌شده توسط مدیر و پس از تأیید صریح به بله منتقل می‌شود. سقف عملیاتی اسپارک ۵ MiB است؛ سیاست مرکزی پیوست‌ها، فرمت واقعی و اسکن اجباری اعمال می‌شوند.</p>
        <input type="file" aria-label="انتخاب فایل برای سفیر" accept={accept} className={t.field} disabled={pending||!status.enabled||!stable} onChange={e=>{setFile(e.target.files?.[0]??null);setUploadConfirm(false);setFileId('');uploadId.current=crypto.randomUUID();invalidate();}}/>
        {file&&<p className={t.muted+' break-all'}>{file.name} · {(file.size/1024/1024).toFixed(2)} MiB</p>}
        <label className={t.label+' flex gap-2 items-start'}><input type="checkbox" checked={uploadConfirm} disabled={pending||!file||!status.enabled||!stable||!!fileId} onChange={e=>setUploadConfirm(e.target.checked)}/>تأیید می‌کنم فایل انتخابی مجاز به انتقال به سرویس بیرونی بله است.</label>
        <button type="button" className={t.secondary} disabled={pending||!status.enabled||!stable||!file||!uploadConfirm||!!fileId} onClick={()=>void upload()}>{busy==='upload'?'در حال اسکن و بارگذاری...':'اسکن و بارگذاری فایل'}</button>
        {fileId&&<div className="min-w-0"><span className={t.muted}>شناسه فایل سفیر:</span><code dir="ltr" className="block break-all text-xs text-emerald-600">{fileId}</code></div>}
      </div>
      <div className="space-y-3">
        <h4 className={t.title+' flex gap-2 items-center'}><Send className="w-4 h-4"/>آزمون و ارسال پیام</h4>
        <label className={t.label}>شماره مقصد (حداکثر {SAFIR_BATCH_LIMIT} شماره، جداشده با سطر جدید یا ویرگول)<textarea rows={3} dir="ltr" className={t.field} value={phones} onChange={e=>edit(setPhones,e.target.value)} placeholder="09xxxxxxxxx" maxLength={600} disabled={pending}/></label>
        <label className={t.label}>نوع پیام<select className={t.field} value={mode} onChange={e=>edit(setMode,e.target.value as MessageMode)} disabled={pending}><option value="message">متن، رسانه و دکمه شیشه‌ای</option><option value="otp">رمز یک‌بارمصرف آزمایشی</option><option value="template">قالب تأییدشده کسب‌وکار</option></select></label>
        {mode==='message'&&<>
          <label className={t.label}>متن / توضیح رسانه<textarea className={t.field} rows={4} maxLength={4000} value={message} onChange={e=>edit(setMessage,e.target.value)} disabled={pending} placeholder="*متن برجسته بله*"/></label>
          {fileId&&<p className="text-xs text-emerald-600 dark:text-emerald-400">فایل بارگذاری‌شده به این پیام پیوست خواهد شد. <button className="underline" disabled={pending} onClick={()=>{setFileId('');invalidate();}}>برداشتن پیوست</button></p>}
          <label className={t.label}>متن رونوشت (اختیاری)<input className={t.field} maxLength={500} value={copy} onChange={e=>edit(setCopy,e.target.value)} disabled={pending}/></label>
          <div className={t.panel+' space-y-2'}><h5 className={t.title}>دکمه شیشه‌ای (اختیاری)</h5><label className={t.label}>عنوان دکمه<input className={t.field} maxLength={80} value={buttonText} onChange={e=>edit(setButtonText,e.target.value)} disabled={pending}/></label><label className={t.label}>عملکرد<select className={t.field} value={buttonKind} onChange={e=>edit(setButtonKind,e.target.value)} disabled={pending}><option value="url">باز کردن پیوند HTTPS</option><option value="web_app">باز کردن مینی‌اپ HTTPS</option><option value="copy_text">کپی متن</option></select></label><label className={t.label}>{buttonKind==='copy_text'?'متن قابل کپی':'نشانی HTTPS'}<input className={t.field} dir={buttonKind==='copy_text'?'auto':'ltr'} maxLength={buttonKind==='copy_text'?500:2048} value={buttonValue} onChange={e=>edit(setButtonValue,e.target.value)} disabled={pending}/></label></div>
          <p className={t.muted}>برای قالب‌بندی مطابق <a className="text-violet-600 underline dark:text-violet-400" href="https://docs.bale.ai/markdown-formatting" target="_blank" rel="noopener noreferrer">راهنمای بله</a> از یک ستاره برای برجسته، یک زیرخط برای کج و ساختار [عنوان](https://...) برای پیوند استفاده کنید.</p>
        </>}
        {mode==='otp'&&<><label className={t.label}>رمز عددی آزمایشی<input type="password" autoComplete="off" dir="ltr" inputMode="numeric" className={t.field} maxLength={10} value={otp} onChange={e=>edit(setOtp,e.target.value)} disabled={pending}/></label><p className={t.muted}>فقط یک مقصد؛ این ابزار آزمایش سفیر است و جایگزین OTP یا احراز هویت واقعی اسپارک نیست.</p></>}
        {mode==='template'&&<><label className={t.label}>شناسه قالب تأییدشده<input value={template} onChange={e=>edit(setTemplate,e.target.value)} className={t.field} dir="ltr" maxLength={128} disabled={pending}/></label><label className={t.label}>متغیرهای قالب؛ هر خط name=value<textarea rows={4} className={t.field} value={fields} onChange={e=>edit(setFields,e.target.value)} maxLength={8000} disabled={pending}/></label><p className={t.muted}>تعریف و تأیید قالب در پنل کسب‌وکار بله انجام می‌شود.</p></>}
        <label className={t.label+' flex items-start gap-2'}><input type="checkbox" checked={secure} onChange={e=>edit(setSecure,e.target.checked)} disabled={pending}/>قابلیت پیام رمزدار ارائه‌دهنده (is_secure)</label>
        <p className={t.muted}>ارسال به سرویس بیرونی ممکن است هزینه داشته باشد. داده محرمانه سازمان را بدون مجوز انتقال ندهید. در وضعیت Airgap، ارسال واقعی نیازمند دسترسی مدیریت‌شده به بله است.</p>
        <button type="button" className={t.secondary} disabled={pending||!!preview} onClick={()=>void makePreview()}><FileText className="w-4 h-4"/>تست ساختار و پیش‌نمایش بدون ارسال</button>
        {preview&&<div className={t.panel+' space-y-3'}>
          <h5 className={t.title}>پیش‌نمایش قابل تأیید ({preview.draft.recipients.length} مخاطب)</h5>
          <div dir="ltr" className="text-xs break-all">{preview.draft.recipients.map(r=>r.phone_number).join(', ')}</div>
          {preview.draft.message_data.message?.text&&<p className="text-sm break-words whitespace-pre-wrap">{preview.draft.message_data.message.text}</p>}
          {preview.draft.message_data.message?.file_id&&<p className={t.muted}>دارای پیوست اسکن‌شده</p>}
          {preview.draft.message_data.message?.copy_text&&<p className={t.muted}>رونوشت: {preview.draft.message_data.message.copy_text}</p>}
          {preview.draft.message_data.message?.reply_markup&&<pre dir="ltr" className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(preview.draft.message_data.message.reply_markup,null,2)}</pre>}
          {preview.draft.message_data.otp_message&&<p className={t.muted}>رمز آزمایشی: { '•'.repeat(preview.draft.message_data.otp_message.otp.length) }</p>}
          {preview.draft.message_data.template_message&&<pre className="whitespace-pre-wrap break-all text-xs">{JSON.stringify(preview.draft.message_data.template_message,null,2)}</pre>}
          <p className={t.muted}>{preview.draft.message_data.is_secure?'گزینه پیام رمزدار روشن است.':'پیام معمولی'}</p>
          <label className={t.label+' flex items-start gap-2'}><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={pending||!status.enabled||!stable}/>گیرندگان و متن را بررسی کردم و ارسال واقعی به بله و هزینه احتمالی را تأیید می‌کنم.</label>
          <div className="flex flex-wrap gap-2"><button type="button" className={t.primary} disabled={pending||!confirmed||!status.enabled||!stable||preview.revision!==status.revision} onClick={()=>void send()}>{busy==='send'?'در حال ارسال...':results.length?'بررسی مجدد همان درخواست‌ها':'ارسال واقعی به بله'}</button><button type="button" className={t.secondary} disabled={pending} onClick={resetResult}>بستن پیش‌نمایش و درخواست جدید</button></div>
          {results.length>0&&<div className="space-y-1" role="status">{results.map(r=><p key={r.request_id} className={t.muted}><span dir="ltr">{preview.draft.recipients.find(p=>p.request_id===r.request_id)?.phone_number}</span> · {resultLabel(r)}{r.provider_id&&<code dir="ltr" className="block break-all text-xs">{r.provider_id}</code>}</p>)}</div>}
        </div>}
      </div></>}
      {busy&&<p role="status" className={t.muted}>در حال پردازش درخواست…</p>}
      {notice&&<p role="status" className="text-xs leading-6 text-emerald-700 dark:text-emerald-400">{notice}</p>}
      {error&&<p role="alert" className="text-xs leading-6 text-rose-700 dark:text-rose-400">{error}</p>}
    </div>
  </section>;
}
export default BaleSafirPanel;
