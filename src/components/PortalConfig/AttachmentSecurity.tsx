import { useEffect, useState } from 'react';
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
  const [reason, why] = useState('');
  const [target, select] = useState('');
  const [users, list] = useState<{ user_id: string; full_name: string | null }[]>([]);
  const [busy, wait] = useState(false);
  const [failed, fail] = useState('');
  async function apply(changes?: object) {
    if (changes && reason.trim().length < 3) {
      toast.error('دلیل تغییر را وارد کنید');
      return;
    }
    wait(true);
    try {
      const { data, error } = await supabase.functions.invoke('chat-attachment-upload?policy=1', {
        body: { changes, reason },
      });
      if (error) throw error;
      if (!data?.revision) throw { status: 503 };
      set(data);
      fail('');
      why('');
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
  const button = 'rounded-lg px-4 py-2 text-white disabled:opacity-50';
  return (
    <section className="space-y-4 rounded-2xl border p-5 text-sm" dir="rtl">
      <h3 className="font-bold">امنیت و مدیریت پیوست‌ها</h3>
      {failed && <p role="alert">{failed}</p>}
      {failed && (
        <button type="button" onClick={() => void apply()}>
          بارگذاری دوباره تنظیمات
        </button>
      )}
      {policy && (
        <>
          <p>
            {policy.stopped
              ? 'توقف اضطراری فعال است'
              : policy.enabled
                ? 'سرویس فعال است'
                : 'سرویس غیرفعال است'}{' '}
            · اسکن همه فایل‌ها الزامی است. صوت و ویدئو مجاز نیستند.
          </p>
          <label className="block">
            دلیل تغییر
            <input
              name="attachmentReason"
              value={reason}
              maxLength={500}
              onChange={(e) => why(e.target.value)}
              className="w-full border rounded p-2 bg-transparent"
            />
          </label>
          <button
            type="button"
            disabled={busy}
            className={button + ' bg-red-700'}
            onClick={() => void apply({ revision: policy.revision, stopped: !policy.stopped })}
          >
            {policy.stopped ? 'رفع توقف اضطراری' : 'توقف اضطراری همه پیوست‌ها'}
          </button>
          <div className="flex flex-wrap gap-4">
            {(Object.keys(switches) as (keyof typeof switches)[]).map((k) => (
              <label key={k}>
                <input
                  type="checkbox"
                  name={'att-' + k}
                  checked={policy[k]}
                  onChange={(e) => set({ ...policy, [k]: e.target.checked })}
                />{' '}
                {switches[k]}
              </label>
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            {(Object.keys(quotas) as (keyof typeof quotas)[]).map((k) => (
              <label key={k}>
                {quotas[k]}
                <input
                  name={'att-' + k}
                  className="block rounded border bg-transparent p-2"
                  type="number"
                  min={1}
                  value={policy[k]}
                  onChange={(e) => set({ ...policy, [k]: Number(e.target.value) })}
                />
              </label>
            ))}
          </div>
          <button
            type="button"
            className={button + ' bg-blue-700'}
            disabled={busy}
            onClick={() => {
              const { senders, ...changes } = policy;
              void apply(changes);
            }}
          >
            ذخیره تنظیمات
          </button>
          <hr />
          <h4 className="font-bold">مجوز ارسال آرشیو رمزدار برای کاربر</h4>
          <p>
            پیش‌فرض برای همه خاموش است. مجوز به‌تنهایی کافی نیست. آرشیو باید با رمز فرستنده کاملاً باز و اسکن
            شود.
          </p>
          <label>
            کاربر{' '}
            <select
              name="archiveUser"
              className="rounded border bg-transparent p-2"
              value={target}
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
          <label className="block">
            شناسهٔ کاربر (برای کاربران خارج از فهرست)
            <input
              name="attachmentUserId"
              dir="ltr"
              className="w-full border rounded p-2 bg-transparent"
              value={target}
              onChange={(e) => select(e.target.value.trim().toLowerCase())}
            />
          </label>
          <button
            type="button"
            className={button + ' bg-slate-700'}
            disabled={!target || busy}
            onClick={() =>
              void apply({ revision: policy.revision, target, allow: !policy.senders.includes(target) })
            }
          >
            {policy.senders.includes(target) ? 'لغو مجوز این کاربر' : 'اعطای مجوز به این کاربر'}
          </button>
        </>
      )}
    </section>
  );
}
