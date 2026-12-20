import { useEffect, useState } from 'react';
import { Phone, Video, Users, Save, Headphones } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { CredentialIdentityField } from '../ui/CredentialIdentityField';

const labels = { audio: 'تماس صوتی', video: 'تماس تصویری', conference: 'ویدئوکنفرانس' };

interface Connection {
  capability: keyof typeof labels;
  endpoint: string;
  has_key: boolean;
  alert_timing: 'immediate' | 'unanswered';
  sms_enabled: boolean;
  bale_enabled: boolean;
  sms_template: string;
  bale_template: string;
}

function ConnectionForm({ initial }: { initial: Connection }) {
  const [settings, setSettings] = useState(initial);
  const [key, setKey] = useState('');
  const [saving, setSaving] = useState(false);
  const Icon = { audio: Phone, video: Video, conference: Users }[settings.capability];
  const inputClass = 'mt-1.5 block min-h-10 w-full min-w-0 max-w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm font-normal text-gray-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-100';
  return (
    <form className="min-w-0 rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800" onSubmit={async event => {
      event.preventDefault();
      if (saving) return;
      setSaving(true);
      try {
        const { error } = await (supabase as any).rpc('save_external_call_connection_v2', {
          p_alert_timing: settings.alert_timing, p_capability: settings.capability, p_endpoint: settings.endpoint, p_key: key || null,
          p_sms_enabled: settings.sms_enabled, p_bale_enabled: settings.bale_enabled,
          p_sms_template: settings.sms_template, p_bale_template: settings.bale_template,
        });
        if (error) throw error;
        setSettings(current => ({ ...current, has_key: current.has_key || Boolean(key) }));
        setKey('');
        toast.success('تنظیمات ذخیره شد');
      } catch {
        toast.error('ذخیره انجام نشد. نشانی HTTPS و کلید مربوط به آن را بررسی کنید.');
      } finally { setSaving(false); }
    }}>
      <fieldset disabled={saving} className="min-w-0 text-sm font-medium text-gray-700 disabled:opacity-70 dark:text-gray-200">
        <legend className="float-right flex w-full flex-wrap items-center gap-2 border-b border-gray-100 px-4 py-3 dark:border-gray-700 sm:px-5">
          <span className="rounded-xl bg-blue-50 p-2 text-blue-600 dark:bg-blue-900/30 dark:text-blue-300"><Icon aria-hidden className="h-4 w-4" /></span>
          <span className="font-bold text-gray-900 dark:text-white">{labels[settings.capability]}</span>
          {settings.has_key && <span className="ms-auto rounded-full bg-emerald-50 px-2.5 py-1 text-xs text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">کلید ذخیره شده</span>}
        </legend>
        <div className="clear-both grid min-w-0 grid-cols-1 gap-4 p-4 sm:p-5 md:grid-cols-2">
          <CredentialIdentityField identity={settings.capability} />
          <label className="block min-w-0">سرویس تماس
            <select className={inputClass} name="provider" value={settings.endpoint.replace(/\/$/, '') === 'https://api.daily.co/v1' ? 'daily' : ''}
              onChange={e => setSettings({ ...settings, endpoint: e.target.value === 'daily' ? 'https://api.daily.co/v1' : '' })}>
              <option value="">انتخاب سرویس</option>
              <option value="daily">Daily</option>
            </select>
          </label>
          <label className="block min-w-0">نشانی API سرویس
            <input className={inputClass} type="url" dir="ltr" name="endpoint" value={settings.endpoint}
              onChange={e => setSettings({ ...settings, endpoint: e.target.value })} />
          </label>
          <label className="block min-w-0">کلید API
            <input className={inputClass} type="password" autoComplete="new-password" dir="ltr" name="api_key"
              value={key} onChange={e => setKey(e.target.value)} />
          </label>
          <label className="block min-w-0">زمان ارسال پیامک و بله
            <select name="alert_timing" className={inputClass} value={settings.alert_timing} onChange={e => setSettings({ ...settings, alert_timing: e.target.value as Connection['alert_timing'] })}>
              <option value="immediate">هم‌زمان با دعوت در اسپارک</option>
              <option value="unanswered">پس از ۳۰ ثانیه بی‌پاسخی</option>
            </select>
          </label>
          {(['sms', 'bale'] as const).map(channel => {
            const title = channel === 'sms' ? 'پیامک' : 'بله';
            const enabled = `${channel}_enabled` as const;
            const template = `${channel}_template` as const;
            return <div key={channel} className="min-w-0 space-y-3 rounded-xl border border-gray-100 bg-gray-50/80 p-3 dark:border-gray-700 dark:bg-gray-900/40">
              <label className="flex min-h-9 cursor-pointer items-center justify-between gap-2">
                ارسال از طریق {title}
                <span className="relative inline-flex h-6 w-11 shrink-0">
                  <input className="peer sr-only" name={enabled} type="checkbox" checked={settings[enabled]}
                  onChange={e => setSettings({ ...settings, [enabled]: e.target.checked })} />
                  <span aria-hidden className="absolute inset-0 rounded-full bg-gray-300 transition-colors after:absolute after:left-1 after:top-1 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow-sm after:transition-transform peer-checked:bg-blue-600 peer-checked:after:translate-x-5 peer-focus-visible:ring-2 peer-focus-visible:ring-blue-400 peer-focus-visible:ring-offset-2 dark:bg-gray-600" />
                </span>
              </label>
              <label className="block min-w-0">متن {title}
                <textarea required rows={3} className={inputClass + ' resize-y leading-6'} name={template} value={settings[template]}
                  onChange={e => setSettings({ ...settings, [template]: e.target.value })} />
              </label>
            </div>;
          })}
        </div>
        <div className="flex justify-end border-t border-gray-100 px-4 py-3 dark:border-gray-700 sm:px-5">
          <button type="submit" className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-wait sm:w-auto">
            <Save aria-hidden className="h-4 w-4" /> {saving ? 'در حال ذخیره…' : 'ذخیره تنظیمات ' + labels[settings.capability]}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

export function ExternalCallSettings() {
  const [rows, setRows] = useState<Connection[]>([]);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const { data, error } = await (supabase as any).rpc('get_external_call_connections_v2');
        if (error) throw error;
        if (active) setRows(data);
      } catch { if (active) setFailed(true); }
    })();
    return () => { active = false; };
  }, []);
  if (failed) return <p role="alert" className="rounded-xl bg-red-50 p-4 text-sm text-red-700 dark:bg-red-900/30 dark:text-red-300">دریافت تنظیمات اتصال به دسترسی مدیر سامانه نیاز دارد. دسترسی و ارتباط با سرور را بررسی کنید.</p>;
  if (!rows.length) return <p role="status" className="p-4 text-sm text-gray-500 dark:text-gray-300">در حال دریافت تنظیمات تماس…</p>;
  return <section dir="rtl" className="mx-auto w-full min-w-0 max-w-5xl space-y-4 sm:space-y-5">
    <header className="space-y-1">
      <h3 className="flex items-center gap-2 text-base font-bold text-gray-900 dark:text-white">
        <Headphones aria-hidden className="h-5 w-5 shrink-0 text-emerald-600" /> اتصال به سرویس تماس بیرونی
      </h3>
      <p className="text-sm leading-6 text-gray-500 dark:text-gray-400">برای فعال‌سازی هر قابلیت، Daily را انتخاب و کلید API آن را ذخیره کنید.</p>
    </header>
    {rows.map(row => <ConnectionForm key={row.capability} initial={row} />)}
  </section>;
}
