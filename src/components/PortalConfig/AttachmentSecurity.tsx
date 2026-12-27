import { useEffect, useState } from 'react';
import { ShieldCheck, ShieldAlert, Save, RefreshCw, Loader as LoaderCircle, Lock as LockKeyhole } from 'lucide-react';
import { SectionCard } from './SectionCard';
import { configTheme } from './configTheme';
import { supabase } from '../../lib/supabase';
import toast from 'react-hot-toast';

import { uploadFailure } from '../../lib/chatUpload';
import { messages } from '../../../supabase/functions/_shared/chatPolicy';

const switches = {
  enabled: 'فعال‌سازی سراسری',
  direct: 'چت خصوصی',
  groups: 'گروه',
  channels: 'کانال',
  images: 'تصاویر',
  documents: 'اسناد',
  archives: 'آرشیوها',
};
const quotas = {
  max_mib: 'حداکثر حجم فایل (MiB)',
  user_mib: 'حجم ۲۴ ساعت هر کاربر (MiB)',
  ip_mib: 'حجم ۲۴ ساعت هر IP (MiB)',
  user_rate: 'ارسال در دقیقه برای هر کاربر',
  ip_rate: 'ارسال در دقیقه برای هر IP',
};
type Settings = Record<keyof typeof switches | 'stopped', boolean> &
  Record<keyof typeof quotas | 'revision', number> & { senders: string[] };
export function AttachmentSecurity() {
  const [policy, set] = useState<Settings>();
  const [target, select] = useState('');
  const [users, list] = useState<{ user_id: string; full_name: string | null }[]>([]);
  const [busy, wait] = useState(false);
  const [failed, fail] = useState('');
  async function apply(changes?: object) {
    wait(true);
    try {
      const { data, error } = await supabase.functions.invoke('chat-attachment-upload?policy=1', {
        body: { changes },
      });
      if (error) throw error;
      if (!data?.revision) throw { status: 503 };
      set(data);
      fail('');
      if (changes) {
        window.dispatchEvent(new Event('spark-attachment-policy'));
        toast.success('سیاست پیوست‌ها ثبت شد');
      }
    } catch (error) {
      const response = (error as { context?: Response })?.context;
      const trace = response instanceof Response ? (await response.clone().json().catch(() => null))?.trace : null;
      const code = await uploadFailure(error);
      const text = code === 'ACCESS' ? 'اجازهٔ مدیریت سیاست پیوست‌ها را ندارید.' : messages[code];
      fail(text + (typeof trace === 'string' && /^[a-f0-9-]{36}$/.test(trace) ? ' شناسه پیگیری ' + trace : ''));
      if (code === 'ACCESS' || code === 'STALE') set(undefined);
      toast.error(text);
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void apply();
  }, []);
  useEffect(() => {
    if (!policy) return;
    void supabase
      .from('profiles')
      .select('user_id,full_name')
      .order('full_name')
      .then(({ data }) => list(data || []));
  }, [policy?.revision]);
  const states = policy?.stopped
    ? { label: 'توقف اضطراری فعال است', color: 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-900/20 dark:text-rose-300' }
    : policy?.enabled
      ? { label: 'سرویس فعال است', color: 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300' }
      : { label: 'سرویس غیرفعال است', color: 'border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300' };
  return (
    <SectionCard title="امنیت و مدیریت پیوست‌ها" icon={ShieldCheck} color="teal">
      <div className="min-w-0 space-y-4 text-sm md:col-span-2" dir="rtl" aria-busy={busy}>
        {failed && (
          <div className="min-w-0 space-y-3 rounded-xl border border-rose-200 bg-rose-50 p-3 dark:border-rose-800 dark:bg-rose-900/20">
            <p role="alert" className="break-all text-xs leading-6 text-rose-700 dark:text-rose-300">{failed}</p>
            <button type="button" className={configTheme.secondary} onClick={() => void apply()} disabled={busy}>
              <RefreshCw className="h-4 w-4 shrink-0" aria-hidden="true" />
              بارگذاری دوباره تنظیمات
            </button>
          </div>
        )}
        {!policy && !failed && (
          <div role="status" className="flex min-w-0 items-center gap-2 py-4 text-xs text-slate-500 dark:text-slate-400">
            {busy && <LoaderCircle className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />}
            در حال دریافت تنظیمات...
          </div>
        )}
        {policy && (
          <>
            <div className={configTheme.panel}>
              <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 space-y-1.5">
                  <span role="status" className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold ${states.color}`}>
                    {policy.stopped ? <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" /> : <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />}
                    <span className="min-w-0 break-words">{states.label}</span>
                  </span>
                  <p className={configTheme.muted}>اسکن همه فایل‌ها الزامی است. صوت و ویدئو مجاز نیستند.</p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  className={configTheme.danger + ' shrink-0'}
                  onClick={() => void apply({ revision: policy.revision, stopped: !policy.stopped })}
                >
                  <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {policy.stopped ? 'رفع توقف اضطراری' : 'توقف اضطراری همه پیوست‌ها'}
                </button>
              </div>
            </div>

            <div className="min-w-0 space-y-2.5">
              <h4 className={configTheme.title}>مسیرها و انواع مجاز پیوست</h4>
              <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                {(Object.keys(switches) as (keyof typeof switches)[]).map((k) => (
                  <label key={k} className="flex min-h-11 min-w-0 cursor-pointer items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-200">
                    <span className="min-w-0 break-words">{switches[k]}</span>
                    <span className="relative block shrink-0">
                      <input
                        type="checkbox"
                        name={'att-' + k}
                        className="peer sr-only"
                        checked={policy[k]}
                        onChange={(e) => set({ ...policy, [k]: e.target.checked })}
                        disabled={busy}
                      />
                      <span aria-hidden="true" className="relative block h-6 w-11 rounded-full bg-slate-300 transition peer-checked:bg-violet-600 peer-focus-visible:ring-2 peer-focus-visible:ring-violet-400 peer-focus-visible:ring-offset-2 peer-disabled:opacity-50 dark:bg-slate-700 dark:peer-checked:bg-violet-500 dark:peer-focus-visible:ring-offset-slate-900">
                        <span className={`absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition-transform ${policy[k] ? 'translate-x-5' : 'translate-x-0'}`} />
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </div>

            <div className="min-w-0 space-y-2.5">
              <h4 className={configTheme.title}>محدودیت‌های حجم و تعداد ارسال</h4>
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                {(Object.keys(quotas) as (keyof typeof quotas)[]).map((k) => (
                  <label key={k} className={configTheme.label}>
                    {quotas[k]}
                    <input
                      name={'att-' + k}
                      className={configTheme.field}
                      dir="ltr"
                      type="number"
                      min={1}
                      disabled={busy}
                      value={policy[k]}
                      onChange={(e) => set({ ...policy, [k]: Number(e.target.value) })}
                    />
                  </label>
                ))}
              </div>
              <div className="flex min-w-0 justify-end">
                <button
                  type="button"
                  className={configTheme.primary}
                  disabled={busy}
                  onClick={() => {
                    const { senders, ...changes } = policy;
                    void apply(changes);
                  }}
                >
                  {busy ? <LoaderCircle className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4 shrink-0" aria-hidden="true" />}
                  ذخیره تنظیمات
                </button>
              </div>
            </div>

            <div className="min-w-0 space-y-3 border-t border-slate-200 pt-4 dark:border-slate-700">
              <h4 className={configTheme.title + ' flex items-center gap-2'}>
                <LockKeyhole className="h-4 w-4 shrink-0 text-violet-600 dark:text-violet-400" aria-hidden="true" />
                <span className="min-w-0 break-words">مجوز ارسال آرشیو رمزدار برای کاربر</span>
              </h4>
              <p className={configTheme.muted}>
                پیش‌فرض برای همه خاموش است. مجوز به‌تنهایی کافی نیست. آرشیو باید با رمز فرستنده کاملاً باز و اسکن شود.
              </p>
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <label className={configTheme.label}>
                  کاربر
                  <select
                    name="archiveUser"
                    className={configTheme.field}
                    value={target}
                    disabled={busy}
                    onChange={(e) => select(e.target.value)}
                  >
                    <option value="">انتخاب کاربر</option>
                    {users.map((u) => (
                      <option key={u.user_id} value={u.user_id}>
                        {u.full_name} · {u.user_id} {policy.senders.includes(u.user_id) ? '✓' : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={configTheme.label}>
                  شناسهٔ کاربر (برای کاربران خارج از فهرست)
                  <input
                    name="attachmentUserId"
                    dir="ltr"
                    className={configTheme.field}
                    value={target}
                    disabled={busy}
                    onChange={(e) => select(e.target.value.trim().toLowerCase())}
                  />
                </label>
              </div>
              <div className="flex min-w-0 justify-end">
                <button
                  type="button"
                  className={policy.senders.includes(target) ? configTheme.danger : configTheme.primary}
                  disabled={!target || busy}
                  onClick={() =>
                    void apply({ revision: policy.revision, target, allow: !policy.senders.includes(target) })
                  }
                >
                  <LockKeyhole className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {policy.senders.includes(target) ? 'لغو مجوز این کاربر' : 'اعطای مجوز به این کاربر'}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </SectionCard>
  );
}
