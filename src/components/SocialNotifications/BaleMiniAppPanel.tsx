import { useEffect, useState } from 'react';
import { Copy, ExternalLink, Smartphone, Save, RefreshCw, ShieldCheck } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { usePermissions } from '../../context/PermissionsContext';
import { configTheme as t } from '../PortalConfig/configTheme';
import { buildBaleMiniAppPreview, EMPTY_MINI_APP, normalizeMiniAppConfig, type BaleMiniAppConfig, type MiniAppAudience, type MiniAppMode } from '../../lib/baleMiniApp';
import toast from 'react-hot-toast';

// Narrow typed bridge for the new RPC while generated database types lag migrations.
const miniAppRpc = supabase.rpc.bind(supabase) as unknown as (
  name: 'bale_miniapp_settings_v1', args: {p_config?: BaleMiniAppConfig}
) => Promise<{data:unknown;error:unknown}>;

const errors: Record<string,string> = {
  BOT_USERNAME: 'نام کاربری بازو فقط می‌تواند شامل حروف لاتین، عدد و زیرخط باشد.',
  SHORT_NAME: 'نام کوتاه مینی‌اپ فقط می‌تواند شامل حروف لاتین، عدد و زیرخط باشد.',
  TARGET_URL: 'آدرس عمومی HTTPS بدون پارامتر، درگاه سفارشی یا اطلاعات ورود وارد کنید.',
  BUTTON_TEXT: 'متن دکمه بین ۱ تا ۲۰ نویسه و بدون کاراکتر کنترلی باشد.',
  START_PARAM: 'پارامتر آزمایشی فقط شامل حروف لاتین، عدد، خط تیره و زیرخط است و نباید حاوی داده شخصی باشد.',
};

export function BaleMiniAppPanel() {
  const { isAdmin } = usePermissions();
  return isAdmin ? <MiniAppAdmin /> : <div className={t.card}><p className={t.body + ' ' + t.muted}>مدیریت مینی‌اپ فقط برای مدیر سامانه در دسترس است.</p></div>;
}

function MiniAppAdmin() {
  const [config, setConfig] = useState<BaleMiniAppConfig>(EMPTY_MINI_APP);
  const [saved, setSaved] = useState<BaleMiniAppConfig | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [startParam,setStartParam] = useState('');
  const [mode,setMode] = useState<MiniAppMode>('');
  const [audience,setAudience] = useState<MiniAppAudience>('private');
  const [previewed,setPreviewed] = useState(false);

  async function load() {
    setBusy(true); setError('');
    try {
      const res = await miniAppRpc('bale_miniapp_settings_v1', {});
      if (res.error || !res.data) throw new Error('LOAD_FAILED');
      const data = res.data as BaleMiniAppConfig & {configured:boolean};
      const next = data.configured ? normalizeMiniAppConfig(data) : EMPTY_MINI_APP;
      setConfig(next); setSaved(data.configured ? next : null);
    } catch {setError('خواندن تنظیمات مینی‌اپ ممکن نشد. دسترسی مدیر، نشست و نسخه دیتابیس را بررسی کنید.');}
    finally {setBusy(false);}
  }
  useEffect(()=>{void load();},[]);
  const edit = (key:keyof BaleMiniAppConfig,value:string) => {
    setConfig(prev=>({...prev,[key]:value})); setPreviewed(false); setError('');
  };
  async function save() {
    setBusy(true);setError('');setPreviewed(false);
    try {
      const next=normalizeMiniAppConfig(config);
      if (new URL(next.target_url).origin === window.location.origin) {
        setError('مینی‌اپ باید روی مبدأ HTTPS مستقل از صفحه اصلی و احراز هویت اسپارک میزبانی شود.');
        return;
      }
      const result=await miniAppRpc('bale_miniapp_settings_v1',{p_config:next});
      if(result.error||!result.data)throw new Error('SAVE_FAILED');
      const persisted=normalizeMiniAppConfig(result.data as BaleMiniAppConfig);
      setConfig(persisted);setSaved(persisted);toast.success('تنظیمات ذخیره شد. ثبت آدرس در BotFather جداگانه انجام می‌شود.');
    }catch(e){setError(errors[e instanceof Error?e.message:'']||'ذخیره تنظیمات ممکن نشد.');}
    finally{setBusy(false);}
  }
  let preview:ReturnType<typeof buildBaleMiniAppPreview>|null=null;
  let validation='';
  try{
    preview=buildBaleMiniAppPreview(config,startParam,mode,audience);
    if(new URL(config.target_url.trim()).origin===window.location.origin){
      preview=null;validation='مبدأ مقصد باید از دامنه‌ای که نشست اسپارک را میزبانی می‌کند مستقل باشد.';
    }
  }catch(e){validation=errors[e instanceof Error?e.message:'']||'تنظیمات را تکمیل کنید.';}
  const unchanged=!!saved&&Object.keys(saved).every(key=>saved[key as keyof BaleMiniAppConfig]===config[key as keyof BaleMiniAppConfig]);
  const copy=async(value:string)=>{try{await navigator.clipboard.writeText(value);toast.success('کپی شد');}catch{toast.error('کپی ممکن نشد. متن را انتخاب کنید.');}};
  const external=(url:string,label:string)=> <a className={t.secondary} target="_blank" rel="noopener noreferrer" href={url}>{label}<ExternalLink className="w-4 h-4"/></a>;
  return <section className={t.card} dir="rtl" aria-label="مینی‌اپ بله">
    <div className={t.header}><Smartphone className="w-5 h-5 text-violet-600"/><h3 className={t.title}>مینی‌اپ بله</h3><span className={t.muted}>{saved?'تنظیمات ثبت شده':'پیکربندی نشده'}</span><button type="button" className={t.secondary+' mr-auto'} onClick={()=>void load()} disabled={busy} aria-label="بازخوانی تنظیمات"><RefreshCw className="w-4 h-4"/></button></div>
    <div className={t.body}>
      <p className={t.muted}>پیکربندی مینی‌اپ اصلی، دکمه منوی بازو و پیوند مستقیم؛ تولید ساختار دکمه برای پیام خصوصی یا گروه و کانال. پارامتر آغاز و حالت نمایش فقط در پیوند مینی‌اپ اعمال می‌شوند.</p>
      <div className={t.panel}><p className={t.muted}><ShieldCheck className="inline w-4 h-4 ml-1"/>ورود و MFA اسپارک مستقل می‌ماند. SDK بله فقط روی مبدأ مستقل و بدون نشست اسپارک اجرا شود. پیوندها به‌تنهایی مجوز ورود نیستند.</p></div>
      <div className="grid gap-3 md:grid-cols-2 min-w-0">
        <label className={t.label}>نام کاربری بازو<input className={t.field} dir="ltr" value={config.bot_username} onChange={e=>edit('bot_username',e.target.value)} placeholder="example_bot" autoComplete="off" maxLength={65} disabled={busy}/></label>
        <label className={t.label}>متن دکمه (حداکثر ۲۰ نویسه)<input className={t.field} value={config.button_text} onChange={e=>edit('button_text',e.target.value)} maxLength={20} disabled={busy}/></label>
        <label className={t.label+' md:col-span-2'}>آدرس HTTPS مینی‌اپ روی مبدأ مستقل<input className={t.field} type="url" dir="ltr" value={config.target_url} onChange={e=>edit('target_url',e.target.value)} placeholder="https://miniapp.example.org/" maxLength={512} autoComplete="off" disabled={busy}/></label>
        <label className={t.label}>نام کوتاه (اختیاری؛ خالی = مینی‌اپ اصلی)<input className={t.field} dir="ltr" value={config.short_name} onChange={e=>edit('short_name',e.target.value)} placeholder="spark" maxLength={64} disabled={busy}/></label>
        <label className={t.label}>حالت نمایش (مینی‌اپ اصلی)<select className={t.field} disabled={!!config.short_name} value={mode} onChange={e=>{setMode(e.target.value as MiniAppMode);setPreviewed(false);}}><option value="">پیش‌فرض بله</option><option value="fullscreen">تمام صفحه</option><option value="compact">جمع‌وجور</option></select></label>
      </div>
      {error&&<p role="alert" className="text-sm break-words text-rose-700 dark:text-rose-300">{error}</p>}
      <div className="flex flex-col sm:flex-row gap-2"><button type="button" className={t.primary} disabled={busy||!preview||unchanged} onClick={()=>void save()}><Save className="w-4 h-4"/>ذخیره تنظیمات</button>{external('https://ble.ir/botfather','ثبت در BotFather')}</div>
      <p className={t.muted}>در BotFather، آدرس مقصد را در بخش مینی‌اپ اصلی، منو یا پیوند مستقیمِ نام کوتاه ثبت کنید. ذخیره در اسپارک ثبت خارجی را انجام نمی‌دهد.</p>
      <div className={t.panel+' space-y-3'}>
        <h4 className={t.title}>پیش‌نمایش و آزمون</h4>
        <label className={t.label}>مخاطب دکمه<select className={t.field} value={audience} onChange={e=>{setAudience(e.target.value as MiniAppAudience);setPreviewed(false);}}><option value="private">گفتگوی خصوصی با بازو</option><option value="group">گروه یا کانال</option></select></label>
        <label className={t.label}>پارامتر آغاز آزمایشی (بدون اطلاعات شخصی؛ اختیاری)<input className={t.field} dir="ltr" value={startParam} onChange={e=>{setStartParam(e.target.value);setPreviewed(false);}} maxLength={64} placeholder="preview" autoComplete="off"/></label>
        <button type="button" disabled={!preview||busy} className={t.secondary} onClick={()=>setPreviewed(true)}>بررسی ساختار و پیش‌نمایش</button>
        {!preview&&<p className={t.muted}>{validation}</p>}
        {previewed&&preview&&<>
          <p role="status" className="text-xs text-emerald-700 dark:text-emerald-300">ساختار آدرس و دکمه معتبر است؛ اتصال واقعی به بله هنوز آزمایش نشده است.</p>
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2 bg-white dark:bg-slate-900">
            <div className="rounded-lg bg-slate-100 dark:bg-slate-800 p-3 text-sm">پیام نمونه: ورود به سامانه</div>
            <span className={t.secondary+' w-full'}>{config.button_text}</span>
          </div>
          <div><label className={t.label}>پیوند قابل کپی</label><code className="block break-all text-left text-xs py-2" dir="ltr">{preview.link}</code><button className={t.secondary} type="button" onClick={()=>void copy(preview!.link)}><Copy className="w-4 h-4"/>کپی پیوند</button></div>
          <div><label className={t.label}>ساختار دکمه Inline برای API بله</label><pre dir="ltr" className="max-w-full max-h-56 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-slate-200 dark:border-slate-700 p-2 text-xs text-left">{JSON.stringify(preview.inlineKeyboard,null,2)}</pre><button type="button" className={t.secondary} onClick={()=>void copy(JSON.stringify(preview!.inlineKeyboard))}><Copy className="w-4 h-4"/>کپی JSON</button></div>
          {preview.replyKeyboard&&<button type="button" className={t.secondary} onClick={()=>void copy(JSON.stringify(preview!.replyKeyboard))}><Copy className="w-4 h-4"/>کپی Reply Keyboard</button>}
          <div className="flex flex-col sm:flex-row flex-wrap gap-2">{unchanged&&external(preview.link,'باز کردن آزمایشی در بله')}{unchanged&&external(config.target_url,'باز کردن آدرس مقصد')}</div>
          {!unchanged&&<p className={t.muted}>برای باز کردن آزمایشی پیوند، ابتدا تنظیمات را ذخیره کنید.</p>}
        </>}
      </div>
      <div className="flex flex-wrap gap-2">{external('https://docs.bale.ai/miniapp','راهنمای رسمی مینی‌اپ')}{external('https://docs.bale.ai/links','راهنمای پیوندها')}</div>
    </div>
  </section>;
}
