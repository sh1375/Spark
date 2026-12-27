import { useState } from 'react';
import { Bot, CircleCheck, Send, ExternalLink, RefreshCw } from 'lucide-react';
import { configTheme as t } from '../PortalConfig/configTheme';
import { callProxy } from './callProxy';

type Profile = { name: string; description: string; short_description: string };
type BotInfo = { id: number; username: string; first_name: string; can_join_groups: boolean; has_main_web_app: boolean; has_topics_enabled: boolean };
type Command = { command: string; description: string };
type TestKind = 'sendMessage' | 'sendPhoto' | 'sendDocument' | 'sendVideo' | 'sendAudio' | 'sendVoice';
const mediaField = {sendPhoto:'photo',sendDocument:'document',sendVideo:'video',sendAudio:'audio',sendVoice:'voice'} as const;
const initialProfile: Profile = {name:'',description:'',short_description:''};
const defaultCommands: Command[] = [{command:'start',description:'شروع و اتصال حساب'},{command:'help',description:'راهنمای بازو'}];
const kinds: {value:TestKind;label:string}[] = [{value:'sendMessage',label:'پیام متنی'},{value:'sendPhoto',label:'تصویر'},{value:'sendDocument',label:'سند'},{value:'sendVideo',label:'ویدئو'},{value:'sendAudio',label:'صوت'},{value:'sendVoice',label:'پیام صوتی'}];

// A local, approximate visual preview: React escapes each text fragment.
// No HTML injection, clickable links, remote requests, or Markdown script execution.
function MessagePreview({ value }: { value:string }) {
  const pattern = /(\[[^\]\n]+\]\([^\n)]+\)|\*[^*\n]+\*|_[^_\n]+_|\x60{3}[\s\S]*?\x60{3})/g;
  return <div dir="auto" className="whitespace-pre-wrap break-words leading-7 text-sm">{value.split(pattern).map((part,i)=>{
    if (part.startsWith('*')&&part.endsWith('*')&&part.length>2) return <strong key={i}>{part.slice(1,-1)}</strong>;
    if (part.startsWith('_')&&part.endsWith('_')&&part.length>2) return <em key={i}>{part.slice(1,-1)}</em>;
    if (part.startsWith('\x60\x60\x60')&&part.endsWith('\x60\x60\x60')) return <code key={i} className="block rounded bg-slate-200/60 p-2 dark:bg-slate-700">{part.slice(3,-3)}</code>;
    const link=part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if(link)return <span key={i} className="underline text-violet-600 dark:text-violet-300" title={link[2]}>{link[1]}</span>;
    return <span key={i}>{part}</span>;
  })}</div>;
}

export function BaleBotTools({ username, ready }: { username:string; ready:boolean }) {
  const [busy,setBusy]=useState(false);
  const [status,setStatus]=useState<{ok:boolean;text:string}|null>(null);
  const [info,setInfo]=useState<BotInfo|null>(null);
  const [profile,setProfile]=useState<Profile>(initialProfile);
  const [profileLoaded,setProfileLoaded]=useState<Partial<Record<keyof Profile,boolean>>>({});
  const [commands,setCommands]=useState<Command[]|null>(null);
  const [kind,setKind]=useState<TestKind>('sendMessage');
  const [chatId,setChatId]=useState('');
  const [message,setMessage]=useState('سلام! این یک *پیام آزمایشی* از اسپارک است.');
  const [fileId,setFileId]=useState('');
  const [buttonLabel,setButtonLabel]=useState('');
  const [buttonKind,setButtonKind]=useState<'url'|'copy'>('url');
  const [buttonValue,setButtonValue]=useState('');
  const [review,setReview]=useState(false);
  const [receipt,setReceipt]=useState<number|null>(null);

  const run = async (fn:()=>Promise<void>) => {
    if (!ready || busy) return;
    setBusy(true);setStatus(null);
    try { await fn(); }
    catch (e) { setStatus({ok:false,text:e instanceof Error ? e.message : 'ارتباط با بازو برقرار نشد.'}); }
    finally { setBusy(false); }
  };
  const request = async (method:string,params?:Record<string,unknown>) => {
    const data=await callProxy('bale',method,params);
    if(data?.ok!==true)throw Error(typeof data?.description==='string'?data.description:'پاسخ معتبر دریافت نشد.');
    return data.result;
  };
  const loadProfile=()=>run(async()=>{
    setProfileLoaded({});setInfo(null);setCommands(null);
    const results=await Promise.allSettled([request('getMe'),request('getMyName'),request('getMyDescription'),request('getMyShortDescription'),request('getMyCommands')]);
    if(results[0].status!=='fulfilled')throw Error('اطلاعات پایه بازو دریافت نشد. توکن ذخیره‌شده را بررسی کنید.');
    setInfo(results[0].value as BotInfo);
    const next={...initialProfile};const loaded:Partial<Record<keyof Profile,boolean>>={};
    const keys=['name','description','short_description'] as const;
    keys.forEach((key,i)=>{const item=results[i+1];if(item.status==='fulfilled'&&typeof item.value?.[key]==='string'){next[key]=item.value[key];loaded[key]=true;}});
    setProfile(next);setProfileLoaded(loaded);
    if(results[4].status==='fulfilled'&&Array.isArray(results[4].value))setCommands(results[4].value);
    const all=results.every(r=>r.status==='fulfilled');
    setStatus({ok:all,text: all?'اطلاعات بازو و فرمان‌ها به‌روز شد.':'اتصال برقرار است؛ برخی امکانات پروفایل در API فعلی پاسخ معتبر ندادند.'});
  });
  const setters={name:'setMyName',description:'setMyDescription',short_description:'setMyShortDescription'} as const;
  const saveField=(field:keyof Profile)=>run(async()=>{
    if(!profileLoaded[field])return;
    if(!window.confirm('این تغییر در پروفایل بازوی بله ثبت و به کاربران نمایش داده می‌شود. ادامه؟'))return;
    await request(setters[field],{[field]:profile[field]});
    setStatus({ok:true,text:'تغییر در بله ثبت شد.'});
  });
  const publishCommands=()=>run(async()=>{
    if(!commands || !window.confirm('فهرست فرمان‌های فعلی بازو با دو فرمان پشتیبانی‌شده در اسپارک (شروع و راهنما) جایگزین می‌شود. ادامه؟'))return;
    await request('setMyCommands',{commands:defaultCommands});
    const result=await request('getMyCommands');
    if(Array.isArray(result))setCommands(result);
    setStatus({ok:true,text:'فرمان‌های شروع و راهنما ثبت و دوباره خوانده شدند.'});
  });
  const updatePreview=()=>{setReview(false);setReceipt(null);setStatus(null);};
  const usernameValid=/^[A-Za-z0-9_]{2,64}$/.test(username.replace(/^@/,''));
  const botUrl=usernameValid ? 'https://ble.ir/'+username.replace(/^@/,'') : '';
  const prepared=()=>{
    const target=chatId.trim();const text=message.trim();const label=buttonLabel.trim(),value=buttonValue.trim();
    if (!(/^-?[1-9]\d{0,15}$/.test(target)&&Number.isSafeInteger(Number(target)))&&!/^@[A-Za-z0-9_]{2,64}$/.test(target)) throw Error('شناسه مقصد را به‌صورت عدد معتبر یا نام کانال با @ وارد کنید.');
    if (kind==='sendMessage'){
      if(!text||Array.from(text).length>4096)throw Error('متن پیام باید بین ۱ تا ۴۰۹۶ کاراکتر باشد.');
      const result:Record<string,unknown>={chat_id:target,text};
      if(label||value){
        if(!label||Array.from(label).length>64||!value)throw Error('عنوان و مقدار دکمه را تکمیل کنید.');
        let button:Record<string,unknown>={text:label};
        if(buttonKind==='url'){
          let url:URL;try{url=new URL(value);}catch{throw Error('نشانی دکمه معتبر نیست.');}
          if(url.protocol!=='https:'||url.username||url.password||value.length>1024)throw Error('فقط نشانی HTTPS بدون اعتبارنامه مجاز است.');
          button={...button,url:value};
        }else{
          if(Array.from(value).length>256)throw Error('متن دکمه رونوشت حداکثر ۲۵۶ کاراکتر است.');
          button={...button,copy_text:{text:value}};
        }
        result.reply_markup={inline_keyboard:[[button]]};
      }
      return result;
    }
    const file=fileId.trim();
    if(!/^[A-Za-z0-9_=-]{1,512}$/.test(file))throw Error('شناسه فایل موجود در بله معتبر نیست؛ ارسال URL یا فایل محلی در اینجا مجاز نیست.');
    if(Array.from(text).length>1024)throw Error('توضیح فایل حداکثر ۱۰۲۴ کاراکتر است.');
    return {chat_id:target,[mediaField[kind]]:file,caption:text};
  };
  const makePreview=()=>{try{prepared();setReview(true);setStatus(null);}catch(e){setStatus({ok:false,text:(e as Error).message});}};
  const send=()=>run(async()=>{
    if(!review)return;
    const params=prepared();
    if(!window.confirm('این پیام واقعاً فقط به مقصد نمایش‌داده‌شده در پیش‌نمایش ارسال خواهد شد. ارسال شود؟'))return;
    setReview(false);setReceipt(null);
    const result=await request(kind,params);
    if(!Number.isSafeInteger(result?.message_id))throw Error('پاسخ ارسال نامشخص است؛ برای جلوگیری از ارسال دوباره، مقصد را بررسی کنید.');
    setReceipt(result.message_id);setStatus({ok:true,text:'ارسال به بله تأیید شد.'});
  });

  return <section className={t.card} dir="rtl">
    <div className={t.header}><Bot className="w-4 h-4 text-violet-500"/><h4 className={t.title}>ابزارهای بازوی بله</h4>
      <a className="text-xs text-violet-600 dark:text-violet-300 mr-auto" href="https://docs.bale.ai/" target="_blank" rel="noopener noreferrer">مستندات رسمی <ExternalLink className="inline w-3 h-3"/></a></div>
    <div className={t.body}>
      {!ready&&<p className={t.muted}>ابتدا توکن بازو را ذخیره کنید و از اعتبار آن مطمئن شوید. تست‌ها از سرور سامانه انجام می‌شوند.</p>}
      <div className={t.panel}>
        <h5 className={t.title}>مشخصات و فرمان‌های بازو</h5>
        <p className={t.muted}>خواندن اطلاعات بدون ارسال پیام؛ تغییر مشخصات فقط با اقدام جداگانه مدیر انجام می‌شود.</p>
        <button type="button" className={t.secondary} disabled={!ready||busy} onClick={loadProfile}><RefreshCw className="w-4 h-4"/>خواندن اطلاعات از API بله</button>
        {info&&<div className="space-y-2 mt-3">
          <p className={t.label}>شناسه بازو: <bdi>{info.id}</bdi> · <bdi>{info.username}</bdi></p>
          <p className={t.muted}>مینی‌اپ اصلی: {info.has_main_web_app?'فعال':'فعال نیست یا گزارش نشده'} · افزودن به گروه: {info.can_join_groups?'مجاز':'مجاز نیست یا گزارش نشده'} · تاپیک: {info.has_topics_enabled?'فعال':'فعال نیست یا گزارش نشده'}</p>
          {([{key:'name',label:'نام',max:64},{key:'description',label:'توضیح خوش‌آمد',max:512},{key:'short_description',label:'توضیح کوتاه پروفایل',max:255}] as const).map(f=><div key={f.key} className="space-y-1">
            <label className={t.label} htmlFor={'bale-profile-'+f.key}>{f.label}</label>
            <textarea id={'bale-profile-'+f.key} className={t.field} rows={f.key==='name'?1:2} maxLength={f.max} disabled={!profileLoaded[f.key]||busy} value={profile[f.key]} onChange={e=>setProfile(old=>({...old,[f.key]:e.target.value}))}/>
            <button type="button" className={t.secondary} disabled={!ready||busy||!profileLoaded[f.key]||(f.key==='name'&&!profile.name.trim())} onClick={()=>saveField(f.key)}>ثبت {f.label} در بله</button>
          </div>)}
          <div className={t.panel}>
            <p className={t.label}>فرمان‌های فعلی</p>
            {commands===null?<p className={t.muted}>دریافت ناموفق است.</p>:commands.length?<ul className="space-y-1">{commands.map(c=><li className={t.muted} key={c.command}><bdi>/{c.command}</bdi> — {c.description}</li>)}</ul>:<p className={t.muted}>فرمانی ثبت نشده است.</p>}
            <p className={t.muted}>فرمان‌های پشتیبانی‌شده در اسپارک: /start و /help. بدون درگاه وب‌هوک احرازشده، پاسخ خودکار در دسترس نیست.</p>
            <button type="button" className={t.secondary} disabled={!ready||busy||commands===null} onClick={publishCommands}>ثبت فرمان‌های اسپارک</button>
          </div>
        </div>}
      </div>
      {botUrl&&<div className={t.panel}>
        <p className={t.label}>پیوندهای بازو</p>
        <div className="flex flex-col sm:flex-row gap-2 mt-2">
          <a className={t.secondary} href={botUrl} target="_blank" rel="noopener noreferrer">مشاهده بازو</a>
          <a className={t.secondary} href={botUrl+'?startgroup'} target="_blank" rel="noopener noreferrer">افزودن به گروه (نسخه وب)</a>
        </div>
        <p className={t.muted}>پیوند اتصال شخصی کاربران از پروفایل خود سامانه تولید می‌شود؛ توکن یا کد اتصال را در این بخش وارد نکنید.</p>
        <a className="text-xs text-violet-600 dark:text-violet-300" href="https://docs.bale.ai/links" target="_blank" rel="noopener noreferrer">راهنمای پیوندها</a>
      </div>}
      <div className={t.panel}>
        <h5 className={t.title}>آزمون ارسال و پیش‌نمایش پیام</h5>
        <p className={t.muted}>هیچ پیامی بدون انتخاب مقصد، پیش‌نمایش و تأیید ارسال نمی‌شود. برای فایل فقط شناسه فایل موجود در بله پذیرفته می‌شود.</p>
        <label className={t.label} htmlFor="bale-test-kind">نوع پیام</label>
        <select id="bale-test-kind" className={t.field} disabled={busy} value={kind} onChange={e=>{setKind(e.target.value as TestKind);updatePreview();}}>{kinds.map(k=><option key={k.value} value={k.value}>{k.label}</option>)}</select>
        <label className={t.label} htmlFor="bale-test-target">شناسه مقصد (الزامی)</label>
        <input id="bale-test-target" className={t.field} dir="ltr" disabled={busy} autoComplete="off" value={chatId} onChange={e=>{setChatId(e.target.value);updatePreview();}} placeholder="Chat ID یا @channel"/>
        {kind!=='sendMessage'&&<><label className={t.label} htmlFor="bale-test-file">شناسه فایل موجود در بله (file_id)</label><input id="bale-test-file" className={t.field} dir="ltr" disabled={busy} autoComplete="off" value={fileId} onChange={e=>{setFileId(e.target.value);updatePreview();}}/></>}
        <label className={t.label} htmlFor="bale-test-message">{kind==='sendMessage'?'متن پیام':'توضیح فایل'}</label>
        <textarea id="bale-test-message" className={t.field} disabled={busy} rows={4} maxLength={kind==='sendMessage'?4096:1024} value={message} onChange={e=>{setMessage(e.target.value);updatePreview();}}/>
        <p className={t.muted}>قالب‌بندی بله: <bdi>*پررنگ* · _کج_ · [عنوان](https://…)</bdi> <a className="text-violet-600 dark:text-violet-300" href="https://docs.bale.ai/markdown-formatting" target="_blank" rel="noopener noreferrer">راهنمای کامل</a></p>
        {kind==='sendMessage'&&<details className="mt-2">
          <summary className="cursor-pointer text-xs font-semibold">دکمه شیشه‌ای (اختیاری)</summary>
          <label className={t.label} htmlFor="bale-button-label">عنوان دکمه</label>
          <input id="bale-button-label" className={t.field} disabled={busy} maxLength={64} value={buttonLabel} onChange={e=>{setButtonLabel(e.target.value);updatePreview();}}/>
          <label className={t.label} htmlFor="bale-button-kind">عملکرد دکمه</label>
          <select id="bale-button-kind" className={t.field} disabled={busy} value={buttonKind} onChange={e=>{setButtonKind(e.target.value as 'url'|'copy');setButtonValue('');updatePreview();}}><option value="url">بازکردن پیوند HTTPS</option><option value="copy">کپی متن</option></select>
          <label className={t.label} htmlFor="bale-button-value">مقدار</label>
          <input id="bale-button-value" className={t.field} disabled={busy} value={buttonValue} onChange={e=>{setButtonValue(e.target.value);updatePreview();}}/>
        </details>}
        <div className="flex gap-2 flex-col sm:flex-row mt-3"><button type="button" className={t.secondary} disabled={busy} onClick={makePreview}>پیش‌نمایش محلی</button><button type="button" className={t.primary} disabled={!ready||!review||busy} onClick={send}><Send className="w-4 h-4"/>ارسال واقعی پیام آزمایشی</button></div>
        {review&&<div className="mt-3 rounded-xl bg-white dark:bg-slate-900 p-3 border border-slate-200 dark:border-slate-700" aria-live="polite">
          <p className={t.label}>پیش‌نمایش تقریبی بله · مقصد <bdi>{chatId}</bdi></p>
          {kind!=='sendMessage'&&<p className={t.muted}>فایل موجود در بله (نمایش محتوای فایل در این پیش‌نمایش امکان‌پذیر نیست)</p>}
          <MessagePreview value={message}/>
          {kind==='sendMessage'&&buttonLabel&&<p className={t.secondary}>{buttonLabel}</p>}
        </div>}
        {receipt!==null&&<p className="mt-2 text-xs text-green-700 dark:text-green-400 flex gap-1"><CircleCheck className="w-4 h-4"/> شناسه پیام ارسال‌شده: <bdi>{receipt}</bdi></p>}
      </div>
      {status&&<p className={'text-xs break-words '+(status.ok?'text-green-700 dark:text-green-400':'text-rose-700 dark:text-rose-400')} role="status">{status.text}</p>}
    </div>
  </section>;
}
