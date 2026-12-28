import { SMS_CREDENTIAL_FIELDS, type SmsCredentialField, writeOnlyCredentialPatch } from '../../lib/writeOnlyCredentials';
import { secureEndpoint } from "../../../supabase/functions/_shared/smsTransport.ts";
import { useState } from 'react';
import { Globe, Save, Loader as Loader2, Eye, EyeOff, Info, ChevronDown } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import toast from 'react-hot-toast';
import type { SmsProvider } from './types';
import { inp } from './types';
import { SMS_VENDORS,SMS_CONNECTIONS,getSmsConnection,isNewSmsConnection } from './connectionCatalog';
import { SmsToggle as Toggle } from '../ConfigToggle';

export function ProviderForm({ provider, initialVendor, onSave, onCancel }: {
  initialVendor?: string;
  provider: Partial<SmsProvider> | null;
  onSave: () => void;
  onCancel: () => void;
}) {
  const blankRest: Partial<SmsProvider> = {
    title: '', provider_name: 'sms.ir', provider_type: 'rest', is_public_gateway: false,
    api_url: 'https://api.sms.ir', api_key: '', line_number: '',
    sender_number: '', is_active: false, username: '', password: '', token: '', is_default: false,
  };
  const blankRahyab: Partial<SmsProvider> = {
    title: '', provider_name: 'rahyab', provider_type: 'rahyab', is_public_gateway: false,
    api_url: '', api_key: '', line_number: '',
    sender_number: '', is_active: false, username: '', password: '', token: '', is_default: false,
  };
  const blankRahyabRest: Partial<SmsProvider> = {
    title: '', provider_name: 'rahyab_rest', provider_type: 'rahyab_rest', is_public_gateway: false,
    api_url: 'https://rahyabbulk.ir:8443/', api_key: '', line_number: '',
    sender_number: '', is_active: false, username: '', password: '', token: '', is_default: false,
  };

  const blankFor=(type:string):Partial<SmsProvider>=>{
    if(type==='rest')return blankRest;
    if(type==='rahyab')return {...blankRahyab,api_url:'https://rahyabbulk.ir:8443/WebService/SMS.asmx'};
    if(type==='rahyab_rest')return blankRahyabRest;
    const c=getSmsConnection(type);
    return c?{...blankRest,provider_name:c.vendor,provider_type:c.type,api_url:c.origin}:blankRest;
  };
  const initialType=SMS_CONNECTIONS.find(c=>c.vendor===initialVendor)?.type||'rest';
  const [form, setForm] = useState<Partial<SmsProvider>>(provider ? { ...provider, api_key: '', username: '', password: '', token: '' } : blankFor(initialType));
  const [selectedVendor, setSelectedVendor] = useState(initialVendor || getSmsConnection(provider?.provider_type)?.vendor || 'sms.ir');
  const [saving, setSaving] = useState(false);
  const [showPass, setShowPass] = useState(false);
  const [clearFields, setClearFields] = useState<Set<SmsCredentialField>>(new Set());

  const set = (k: keyof SmsProvider, v: any) => setForm(f => ({ ...f, [k]: v }));
  const credentialPresent = (key: SmsCredentialField) => !clearFields.has(key) && Boolean(form[key]?.trim() || (form.id && form[`${key}_configured`]));
  const clearControl = (key: SmsCredentialField) => {
    if (!form.id || !form[`${key}_configured`]) return null;
    return <label className="flex items-center gap-2 text-xs text-gray-500 mt-1"><input type="checkbox" checked={clearFields.has(key)} onChange={e => { const checked = e.target.checked; if (checked) set(key, ''); setClearFields(old => { const next = new Set(old); checked ? next.add(key) : next.delete(key); return next; }); }} /> پاک کردن مقدار فعلی هنگام ذخیره</label>;
  };
  const isRahyab = form.provider_type === 'rahyab';
  const isRahyabRest = form.provider_type === 'rahyab_rest';
  const expanded=isNewSmsConnection(form.provider_type);
  const method=getSmsConnection(form.provider_type);
  const switchType = (type: string) => setForm(f => ({...blankFor(type),title:f.title||''}));

  const handleSave = async () => {
    if (!secureEndpoint(form.api_url || '')) {
      toast.error('آدرس HTTPS معتبر برای سرویس پیامک الزامی است');
      return;
    }
    if (!form.title?.trim()) { toast.error('عنوان الزامی است'); return; }
    if(expanded&&(!method||!credentialPresent('api_key')||(method.username&&!credentialPresent('username'))||!/^\d{3,32}$/.test(form.line_number||''))){
      toast.error('کلید API، شماره خط و در صورت نیاز نام کاربری را وارد کنید');return;
    }
    if ((isRahyab || isRahyabRest) && !credentialPresent('username') && !credentialPresent('token')) {
      toast.error('نام کاربری یا توکن الزامی است'); return;
    }
    if ((isRahyab || isRahyabRest) && !form.line_number?.trim()) {
      toast.error(isRahyabRest ? 'شماره فرستنده الزامی است' : 'شماره اختصاصی الزامی است'); return;
    }
    setSaving(true);

    const payload = {
      title: form.title,
      provider_name: form.provider_name || '',
      provider_type: form.provider_type || 'rest',
      api_url: expanded ? method!.origin : form.api_url || '',
      line_number: form.line_number || '',
      sender_number: form.sender_number || '',
      is_active: form.is_active ?? false,
      is_public_gateway: expanded ? false : form.is_public_gateway ?? false,
      is_default: expanded ? false : form.is_default ?? false,
      ...writeOnlyCredentialPatch(SMS_CREDENTIAL_FIELDS, form, clearFields, Boolean(form.id)),
    };

    if (form.id) {
      const { data, error } = await supabase.from('sms_providers').update({
        ...payload, updated_at: new Date().toISOString(),
      }).eq('id', form.id).select('id').maybeSingle();
      if (error || data?.id !== form.id) { toast.error('خطا در ذخیره'); setSaving(false); return; }
    } else {
      const { data, error } = await supabase.from('sms_providers').insert([payload]).select('id').single();
      if (error || !data?.id) { toast.error('خطا در ایجاد سرویس‌دهنده'); setSaving(false); return; }
    }
    toast.success(form.id ? 'سرویس‌دهنده ویرایش شد' : 'سرویس‌دهنده اضافه شد');
    setSaving(false);
    onSave();
  };

  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 p-6 space-y-5">
      <div className="flex items-center gap-3">
        <Globe className="w-5 h-5 text-green-500" />
        <h4 className="font-semibold text-gray-800 dark:text-white">{form.id ? 'ویرایش سرویس‌دهنده' : 'افزودن سرویس‌دهنده جدید'}</h4>
      </div>

      {form.id && <p className="text-xs text-gray-500">اعتبارنامه‌های ثبت‌شده نمایش داده نمی‌شوند. فیلد خالی مقدار قبلی را حفظ می‌کند؛ برای حذف، گزینه پاک کردن را انتخاب کنید.</p>}
      {/* Type selector */}
      <div>
        <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-2">سرویس‌دهنده *</label>
        <div className="flex flex-wrap gap-2 mb-4">
          {SMS_VENDORS.map(vendor => <button key={vendor.key} type="button" aria-pressed={selectedVendor===vendor.key} disabled={!!form.id || !!initialVendor} onClick={() => {setSelectedVendor(vendor.key); switchType(SMS_CONNECTIONS.find(c=>c.vendor===vendor.key)?.type||'rest');}} className={`px-4 py-2 rounded-xl border text-sm ${selectedVendor===vendor.key?'border-green-500 text-green-600 dark:text-green-400':'border-gray-200 dark:border-gray-600'}`}>{vendor.label}</button>)}
        </div>
        <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-2">روش اتصال *</label>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {SMS_CONNECTIONS.filter(c=>form.id?c.type===form.provider_type:c.vendor===selectedVendor).map(c=>({key:c.type,label:c.method,desc:c.origin})).map(pt => (
            <button key={pt.key} type="button"
              onClick={() => !form.id && switchType(pt.key)}
              disabled={!!form.id}
              className={`p-3.5 rounded-xl border-2 text-right transition-all ${form.provider_type === pt.key ? 'border-green-400 bg-green-50 dark:bg-green-900/20' : 'border-gray-200 dark:border-gray-600 hover:border-gray-300 dark:hover:border-gray-500'} ${form.id ? 'cursor-default' : 'cursor-pointer'}`}
            >
              <p className={`text-sm font-semibold ${form.provider_type === pt.key ? 'text-green-700 dark:text-green-300' : 'text-gray-600 dark:text-gray-300'}`}>{pt.label}</p>
              <p className="text-xs text-gray-400 mt-0.5">{pt.desc}</p>
              {form.provider_type === pt.key && <span className="inline-block mt-1.5 text-xs text-green-600 dark:text-green-400 font-medium">● انتخاب شده</span>}
            </button>
          ))}
        </div>
        {form.id && <p className="text-xs text-gray-400 mt-1.5">برای حفظ سوابق، روش اتصال ثبت‌شده تغییر نمی‌کند؛ می‌توانید اتصال دیگری اضافه کنید.</p>}
      </div>

      {/* Title */}
      <div>
        <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">عنوان *</label>
        <input className={inp} value={form.title || ''} onChange={e => set('title', e.target.value)}
          placeholder={isRahyab ? 'مثال: رهیاب رایان اصلی' : 'مثال: sms.ir اصلی'} />
      </div>

      {/* REST fields (sms.ir only — not shown for rahyab SOAP or rahyab REST) */}
      {!isRahyab && !isRahyabRest && !expanded && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="md:col-span-2">
            <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">کلید API (X-API-KEY) *</label>
            <input className={inp} disabled={clearFields.has('api_key')} type="password" autoComplete="new-password" value={form.api_key || ''} onChange={e => set('api_key', e.target.value)}
              placeholder={form.api_key_configured ? "کلید API موجود است" : "کلید API جدید"} dir="ltr" />
            {clearControl('api_key')}
            <p className="text-xs text-gray-400 mt-1">از پنل sms.ir ← برنامه‌نویسان ← لیست کلیدهای API دریافت کنید</p>
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">شماره خط *</label>
            <input className={inp} value={form.line_number || ''} onChange={e => set('line_number', e.target.value)}
              placeholder="مثال: 30004505000017" dir="ltr" />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">آدرس پایه API</label>
            <input className={inp} value={form.api_url || ''} onChange={e => set('api_url', e.target.value)}
              placeholder="https://api.sms.ir" dir="ltr" />
          </div>
          <div>
            <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">نام کاربری (اختیاری)</label>
            <input className={inp} disabled={clearFields.has('username')} value={form.username || ''} onChange={e => set('username', e.target.value)} placeholder={form.username_configured ? "نام کاربری موجود است" : ""} dir="ltr" />
            {clearControl('username')}
          </div>
          <div className="relative">
            <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">کلمه عبور (اختیاری)</label>
            <input className={inp + ' pl-10'} type={showPass ? 'text' : 'password'}
              disabled={clearFields.has('password')} autoComplete="new-password" value={form.password || ''} onChange={e => set('password', e.target.value)} placeholder={form.password_configured ? "رمز موجود است" : ""} dir="ltr" />
              {clearControl('password')}
            <button type="button" onClick={() => setShowPass(v => !v)} className="absolute left-3 top-8 text-gray-400 hover:text-gray-600 transition-colors">
              {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
        </div>
      )}

      {expanded && method && <div className="space-y-4 rounded-xl border border-gray-200 dark:border-gray-600 p-4">
        <p className="text-xs text-gray-500 dark:text-gray-400">هر اتصال اعتبارنامه مستقل دارد؛ ابتدا ذخیره و در «تست سامانه» آزمایش کنید. فعال‌سازی فقط برای گروه‌بندی اعلان‌های عادی است؛ ورود پیامکی و درگاه پیش‌فرض فعلاً از اتصال فعلی استفاده می‌کنند.</p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <label className="block text-xs text-gray-600 dark:text-gray-300">کلید API *
            <input className={inp} type="password" autoComplete="new-password" dir="ltr" disabled={clearFields.has('api_key')} value={form.api_key||''} onChange={e=>set('api_key',e.target.value)} placeholder={form.api_key_configured?'کلید موجود است':'کلید جدید'} />{clearControl('api_key')}
          </label>
          {method.username&&<label className="block text-xs text-gray-600 dark:text-gray-300">نام کاربری *
            <input className={inp} type="password" autoComplete="off" dir="ltr" disabled={clearFields.has('username')} value={form.username||''} onChange={e=>set('username',e.target.value)} placeholder={form.username_configured?'نام کاربری موجود است':'نام کاربری'} />{clearControl('username')}
          </label>}
          <label className="block text-xs text-gray-600 dark:text-gray-300">شماره خط ارسال *
            <input className={inp} dir="ltr" inputMode="numeric" value={form.line_number||''} onChange={e=>set('line_number',e.target.value)} />
          </label>
          <label className="block text-xs text-gray-600 dark:text-gray-300">آدرس رسمی (ثابت)
            <input className={inp} dir="ltr" readOnly value={method.origin} />
          </label>
        </div>
      </div>}
      {/* Rahyab SOAP fields */}
      {isRahyab && (
        <div className="space-y-4">
          <div className="flex items-start gap-3 px-4 py-3 bg-teal-50 dark:bg-teal-900/20 border border-teal-200 dark:border-teal-800 rounded-2xl">
            <Info className="w-4 h-4 text-teal-500 flex-shrink-0 mt-0.5" />
            <p className="text-xs text-teal-700 dark:text-teal-300 leading-relaxed">
              برای امنیت بیشتر از <strong>توکن</strong> به جای نام کاربری استفاده کنید. در صورت وجود توکن، نام کاربری نادیده گرفته می‌شود.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">توکن (اولویت اول)</label>
              <input className={inp} disabled={clearFields.has('token')} type="password" autoComplete="new-password" value={form.token || ''} onChange={e => set('token', e.target.value)}
                placeholder={form.token_configured ? "توکن موجود است" : "توکن جدید"} dir="ltr" />
              {clearControl('token')}
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">نام کاربری</label>
              <input className={inp} disabled={clearFields.has('username')} value={form.username || ''} onChange={e => set('username', e.target.value)}
                placeholder={form.username_configured ? "نام کاربری موجود است" : "نام کاربری جدید"} dir="ltr" />
              {clearControl('username')}
            </div>
            <div className="relative">
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">کلمه عبور</label>
              <input className={inp + ' pl-10'} type={showPass ? 'text' : 'password'}
                disabled={clearFields.has('password')} autoComplete="new-password" value={form.password || ''} onChange={e => set('password', e.target.value)} placeholder={form.password_configured ? "رمز موجود است" : ""} dir="ltr" />
              {clearControl('password')}
              <button type="button" onClick={() => setShowPass(v => !v)} className="absolute left-3 top-8 text-gray-400 hover:text-gray-600 transition-colors">
                {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">شماره اختصاصی *</label>
              <input className={inp} value={form.line_number || ''} onChange={e => set('line_number', e.target.value)}
                placeholder="مثال: 5000123" dir="ltr" />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">آدرس وب‌سرویس SOAP</label>
              <input className={inp} value={form.api_url || ''} onChange={e => set('api_url', e.target.value)} dir="ltr" />
              <p className="text-xs">نشانی HTTPS تأییدشدهٔ سرویس را وارد کنید.</p>
            </div>
          </div>
        </div>
      )}

      {/* Rahyab REST fields */}
      {isRahyabRest && (
        <div className="space-y-4">
          <div className="flex items-start gap-3 px-4 py-3 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-2xl">
            <Info className="w-4 h-4 text-blue-500 flex-shrink-0 mt-0.5" />
            <p className="text-xs text-blue-700 dark:text-blue-300 leading-relaxed">
              می‌توانید <strong>توکن</strong> را به جای نام کاربری استفاده کنید. در این حالت مقدار Username برابر توکن خواهد بود و Password می‌تواند هر رشته تصادفی حداقل ۵ کاراکتری باشد. این روش باعث می‌شود نام کاربری و رمز عبور اصلی افشا نشوند.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">توکن (اختیاری — جایگزین نام کاربری)</label>
              <input className={inp} disabled={clearFields.has('token')} type="password" autoComplete="new-password" value={form.token || ''} onChange={e => set('token', e.target.value)}
                placeholder={form.token_configured ? "توکن موجود است" : "توکن جدید"} dir="ltr" />
              {clearControl('token')}
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">نام کاربری {credentialPresent('token') ? '(نادیده گرفته می‌شود — توکن فعال است)' : '*'}</label>
              <input className={inp} disabled={clearFields.has('username')} value={form.username || ''} onChange={e => set('username', e.target.value)}
                placeholder={form.username_configured ? "نام کاربری موجود است" : "نام کاربری جدید"} dir="ltr" />
              {clearControl('username')}
            </div>
            <div className="relative">
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">کلمه عبور *</label>
              <input className={inp + ' pl-10'} type={showPass ? 'text' : 'password'}
                disabled={clearFields.has('password')} autoComplete="new-password" value={form.password || ''} onChange={e => set('password', e.target.value)}
                placeholder={form.password_configured ? "رمز موجود است" : "رمز جدید"} dir="ltr" />
              {clearControl('password')}
              <button type="button" onClick={() => setShowPass(v => !v)} className="absolute left-3 top-8 text-gray-400 hover:text-gray-600 transition-colors">
                {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            <div>
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">شماره فرستنده (from) *</label>
              <input className={inp} value={form.line_number || ''} onChange={e => set('line_number', e.target.value)}
                placeholder="مثال: 50001805" dir="ltr" />
            </div>
            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">آدرس پایه API</label>
              <input className={inp} value={form.api_url || ''} onChange={e => set('api_url', e.target.value)} dir="ltr" />
              <p className="text-xs">نشانی HTTPS تأییدشدهٔ سرویس را وارد کنید.</p>
            </div>
          </div>
        </div>
      )}

      {/* Status + toggles (common) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div>
          <label className="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">وضعیت</label>
          <div className="relative">
            <select className={inp + ' appearance-none pl-8'} value={form.is_active ? 'active' : 'inactive'}
              onChange={e => set('is_active', e.target.value === 'active')}>
              <option value="active">فعال</option>
              <option value="inactive">غیرفعال</option>
            </select>
            <ChevronDown className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
          </div>
        </div>
      </div>

      {!expanded&&<div className="flex flex-wrap gap-4">
        <div className="flex items-center gap-3 bg-gray-50 dark:bg-gray-700 rounded-xl px-4 py-2.5">
          <span className="text-sm text-gray-600 dark:text-gray-300">درگاه عمومی</span>
          <Toggle value={!!form.is_public_gateway} onChange={v => set('is_public_gateway', v)} color="bg-blue-500" />
        </div>
        <div className="flex items-center gap-3 bg-gray-50 dark:bg-gray-700 rounded-xl px-4 py-2.5">
          <span className="text-sm text-gray-600 dark:text-gray-300">سرویس‌دهنده پیش‌فرض</span>
          <Toggle value={!!form.is_default} onChange={v => set('is_default', v)} color="bg-amber-500" />
        </div>
      </div>}

      <div className="flex gap-3 pt-1">
        <button onClick={handleSave} disabled={saving}
          className="flex items-center gap-2 px-6 py-2.5 bg-green-500 hover:bg-green-600 disabled:opacity-60 text-white rounded-xl text-sm font-medium transition">
          {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
          {saving ? 'در حال ذخیره...' : 'ذخیره'}
        </button>
        <button onClick={onCancel} className="px-5 py-2.5 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 rounded-xl text-sm transition">
          انصراف
        </button>
      </div>
    </div>
  );
}
