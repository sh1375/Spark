import { useEffect, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import { listCurrentUserTotpFactors, verifyTotpFactor, validateTotpCode } from '../services/mfaOperations';
import type { TotpFactor } from '../services/totpFactors';

type Account = {
  user_id: string;
  full_name: string;
  username: string;
  mfa_method: string | null;
  verified: boolean;
  expires: string | null;
};
type Result = { users?: Account[]; ticket?: string; ok?: boolean; error?: string };
const actions = {
  pause: 'تعلیق ۱۵ دقیقه‌ای',
  enable: 'فعال‌سازی',
  reset: 'ابطال و ثبت مجدد',
};
const errors: Record<string, string> = {
  DENIED: 'دسترسی مدیریت امنیت لازم است.',
  PROTECTED: 'این حساب یا روش ورود از این بخش قابل تغییر نیست.',
  POLICY: 'سیاست فعلی سامانه اجازه این تغییر را نمی‌دهد.',
  REQUIRED: 'تعلیق فقط برای حساب دارای عامل تأییدشده با سیاست اختیاری و زمان‌بند فعال مجاز است.',
  STALE: 'وضعیت کاربر تغییر کرده است. دوباره جستجو کنید.',
  EXPIRED: 'مهلت درخواست تمام شد. دوباره تلاش کنید.',
  PROOF: 'تأیید تازه مدیر ثبت نشد. با کد جدید تلاش کنید.',
  INVALID: 'عملیات یا دلیل معتبر نیست.',
};
async function request(op: string, data: Record<string, string> = {}) {
  const response = await supabase.rpc('security_admin_totp_v1', { p_op: op, p_data: data });
  const result = response.data as Result | null;
  if (response.error || !result) throw Error('SERVICE');
  if (result.error) throw Error(result.error);
  return result;
}

export function SecurityAdminTotp() {
  const [users, setUsers] = useState<Account[]>();
  const [query, setQuery] = useState('');
  const [version, setVersion] = useState(0);
  const [selected, setSelected] = useState<Account>();
  const [action, setAction] = useState<keyof typeof actions>('enable');
  const [reason, setReason] = useState('');
  const [code, setCode] = useState('');
  const [factors, setFactors] = useState<TotpFactor[]>([]);
  const [factor, setFactor] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      request('search', { query })
        .then((r) => {
          if (live) setUsers(r.users);
        })
        .catch(() => {
          if (live) setUsers(undefined);
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, version]);

  async function choose(user: Account, operation: keyof typeof actions) {
    setSelected(user);
    setAction(operation);
    setReason('');
    setCode('');
    setNotice('');
    setFactors([]);
    setFactor('');
    setBusy(true);
    try {
      const own = (await listCurrentUserTotpFactors()).filter((f) => f.status === 'verified');
      setFactors(own);
      setFactor(own[0]?.id ?? '');
      if (!own.length) setNotice('ابتدا Authenticator حساب مدیریتی خود را فعال کنید.');
    } catch {
      setNotice('خواندن عامل تأیید مدیر ناموفق بود.');
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    const otp = validateTotpCode(code);
    if (!selected || !factor || !otp || busy) return;
    setBusy(true);
    setNotice('');
    setCode('');
    try {
      const { ticket } = await request('prepare', {
        target: selected.user_id,
        action,
        reason: reason.trim(),
      });
      if (!ticket) throw Error('SERVICE');
      await verifyTotpFactor(factor, otp);
      const result = await request('confirm', { ticket });
      if (!result.ok) throw Error('SERVICE');
      setNotice(actions[action] + ' برای ' + selected.full_name + ' انجام شد. نشست‌های قبلی پایان یافت.');
      setSelected(undefined);
      setReason('');
      setVersion((v) => v + 1);
    } catch (error) {
      const key = error instanceof Error ? error.message : 'SERVICE';
      setNotice(
        errors[key] ??
          (key === 'SERVICE'
            ? 'نتیجه عملیات مشخص نیست. پیش از تلاش مجدد وضعیت را بررسی کنید.'
            : 'کد مدیر تأیید نشد. کد جدید را وارد کنید.'),
      );
      setVersion((v) => v + 1);
    } finally {
      setBusy(false);
    }
  }
  if (!users) return null;
  const field = 'w-full rounded-xl border p-2 dark:bg-gray-800';
  return (
    <section className="space-y-3 border-t pt-5 text-sm dark:text-white" dir="rtl">
      <h3 className="font-bold">مدیریت Authenticator کاربران</h3>
      <p>
        پس از احراز هویت صاحب حساب اقدام کنید. حساب‌های مدیریتی و روش پیامکی از این فهرست قابل تغییر نیستند.
      </p>
      <input
        className={field}
        disabled={busy}
        aria-label="جستجوی حساب"
        placeholder="نام، نام کاربری یا شناسه"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setSelected(undefined);
          setNotice('');
          setCode('');
        }}
      />
      {!selected && (
        <div className="max-h-72 divide-y overflow-auto">
          {!users.length && <p>حسابی پیدا نشد.</p>}
          {users.map((u) => (
            <div key={u.user_id} className="space-y-2 py-3">
              <strong>
                {u.full_name} · <bdi>{u.username || u.user_id}</bdi>
              </strong>
              <p>
                {u.mfa_method === 'sms'
                  ? 'پیامکی'
                  : u.mfa_method === 'totp'
                    ? u.verified
                      ? 'فعال'
                      : 'در انتظار ثبت مجدد'
                    : u.expires
                      ? 'تعلیق تا ' + new Date(u.expires).toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' })
                      : 'غیرفعال'}
              </p>
              {(!u.mfa_method || u.mfa_method === 'totp') && (
                <div className="flex flex-wrap gap-2">
                  {(Object.keys(actions) as (keyof typeof actions)[])
                    .filter((k) =>
                      k === 'enable'
                        ? !u.mfa_method
                        : k === 'pause'
                          ? u.mfa_method === 'totp' && u.verified
                          : u.verified || u.mfa_method === 'totp',
                    )
                    .map((k) => (
                      <button
                        key={k}
                        type="button"
                        disabled={busy}
                        className="rounded-lg border px-3 py-1"
                        onClick={() => choose(u, k)}
                      >
                        {actions[k]}
                      </button>
                    ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {selected && (
        <fieldset disabled={busy} className="space-y-3 rounded-xl border p-4">
          <strong>
            {actions[action]} · {selected.full_name} · <bdi>{selected.username || selected.user_id}</bdi>
          </strong>
          <p>همه نشست‌های کاربر پایان می‌یابد و تغییر به او اطلاع داده می‌شود.</p>
          {action === 'reset' && (
            <p className="text-rose-600">
              همه کدهای Authenticator قبلی باطل می‌شوند. فقط صاحب حساب هنگام راه‌اندازی مجدد بارکد جدید را
              می‌بیند.
            </p>
          )}
          {action === 'pause' && <p>در این مدت ورود بدون Authenticator ممکن است. عامل فعلی حفظ می‌شود.</p>}
          <textarea
            className={field}
            value={reason}
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
            placeholder="دلیل یا شماره درخواست تأییدشده، حداقل ۸ حرف، بدون رمز و کد"
          />
          {factors.length > 1 && (
            <select className={field} value={factor} onChange={(e) => setFactor(e.target.value)}>
              {factors.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.friendlyName || f.id}
                </option>
              ))}
            </select>
          )}
          <label>
            کد تازه Authenticator خود مدیر
            <input
              type="password"
              dir="ltr"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              className={field}
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
          </label>
          <div className="flex gap-3">
            <button
              type="button"
              disabled={!factor || !validateTotpCode(code) || reason.trim().length < 8}
              onClick={confirm}
              className="rounded-lg bg-blue-700 px-4 py-2 text-white disabled:opacity-40"
            >
              تأیید و اجرا
            </button>
            <button
              type="button"
              onClick={() => {
                setSelected(undefined);
                setCode('');
                setNotice('');
              }}
            >
              انصراف
            </button>
          </div>
        </fieldset>
      )}
      <p role="status">{notice}</p>
    </section>
  );
}
