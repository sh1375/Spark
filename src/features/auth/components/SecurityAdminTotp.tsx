import { LockKeyhole, Pause, Power, RefreshCw, RotateCcw, Search, ShieldCheck } from 'lucide-react';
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
  security_admin?: boolean;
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
  const [scope, setScope] = useState<'all' | 'security'>('all');
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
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
    setLoading(true);
    const timer = setTimeout(() => {
      request('search', { query, scope, offset: String(offset) })
        .then((r) => {
          if (live) setUsers(scope === 'security' ? r.users?.filter((u) => u.security_admin) : r.users);
        })
        .catch(() => {
          if (live) setUsers(undefined);
        })
        .finally(() => {
          if (live) setLoading(false);
        });
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, scope, offset, version]);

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
  const field =
    'w-full rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-xs text-slate-800 outline-none transition focus:border-blue-400 focus:ring-2 focus:ring-blue-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:ring-blue-900';
  const neutral =
    'inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800';
  return (
    <section
      className="col-span-full min-w-0 space-y-3 text-xs leading-6 text-slate-700 dark:text-slate-200"
      dir="rtl"
    >
      {!selected && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-auto sm:min-w-56">
              <Search size={16} className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                className={field + ' pr-10'}
                aria-label="جستجوی حساب"
                placeholder="نام، نام کاربری یا شناسه"
                value={query}
                maxLength={100}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setOffset(0);
                  setNotice('');
                }}
              />
            </div>
            <div className="inline-flex rounded-xl bg-slate-100 p-1 dark:bg-slate-800">
              {(['all', 'security'] as const).map((key) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={scope === key}
                  className={
                    'rounded-lg px-3 py-1.5 text-xs font-semibold transition ' +
                    (scope === key
                      ? 'bg-white text-blue-700 shadow-sm dark:bg-slate-700 dark:text-blue-200'
                      : 'text-slate-500 dark:text-slate-400')
                  }
                  onClick={() => {
                    setScope(key);
                    setOffset(0);
                    setNotice('');
                  }}
                >
                  {key === 'all' ? 'همه کاربران' : 'Security Admin'}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={neutral}
              aria-label="تازه‌سازی"
              onClick={() => setVersion((v) => v + 1)}
            >
              <RefreshCw size={15} />
            </button>
          </div>
          <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-700">
            <div className="hidden grid-cols-[minmax(0,1fr)_26%_34%] bg-slate-50 px-4 py-2 font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-300 lg:grid">
              <span>حساب کاربری</span>
              <span>وضعیت ورود</span>
              <span className="text-left">عملیات</span>
            </div>
            <div
              className="max-h-[55vh] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800"
              aria-busy={loading}
            >
              {loading || !users?.length ? (
                <p className="p-6 text-center text-slate-500">
                  {loading
                    ? 'در حال دریافت کاربران…'
                    : users
                      ? 'حسابی پیدا نشد.'
                      : 'دریافت فهرست ممکن نشد. دسترسی را بررسی و دوباره تلاش کنید.'}
                </p>
              ) : (
                users.slice(0, 30).map((u) => {
                  const active = u.mfa_method === 'totp' && u.verified;
                  const pending = u.mfa_method === 'totp' && !u.verified;
                  const status = active
                    ? 'فعال'
                    : pending
                      ? 'در انتظار ثبت'
                      : u.mfa_method === 'sms'
                        ? 'پیامکی'
                        : u.expires
                          ? 'تعلیق تا ' +
                            new Date(u.expires).toLocaleTimeString('fa-IR', {
                              hour: '2-digit',
                              minute: '2-digit',
                              timeZone: 'Asia/Tehran',
                            })
                          : 'غیرفعال';
                  const tone = active
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'
                    : pending || u.expires
                      ? 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-300'
                      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
                  return (
                    <div
                      key={u.user_id}
                      className="grid items-center gap-y-2 px-4 py-3 transition hover:bg-slate-50/70 dark:hover:bg-slate-800/50 lg:grid-cols-[minmax(0,1fr)_26%_34%]"
                    >
                      <div className="flex min-w-0 items-center gap-2.5 pl-2">
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-blue-50 font-bold text-blue-700 dark:bg-blue-500/10 dark:text-blue-300">
                          {u.security_admin ? (
                            <ShieldCheck size={18} />
                          ) : (
                            u.full_name?.trim().slice(0, 1) || '؟'
                          )}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <strong className="break-words text-slate-800 dark:text-slate-100">
                              {u.full_name || 'بدون نام'}
                            </strong>
                            {u.security_admin && (
                              <span className="rounded-md bg-indigo-50 px-1.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300">
                                Security Admin
                              </span>
                            )}
                          </div>
                          <bdi
                            dir="ltr"
                            className="block truncate text-right text-[11px] text-slate-500 dark:text-slate-400"
                          >
                            {u.username || u.user_id}
                          </bdi>
                        </div>
                      </div>
                      <span
                        className={
                          'inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-0.5 font-medium ' +
                          tone
                        }
                      >
                        <i className="h-1.5 w-1.5 rounded-full bg-current" />
                        {status}
                      </span>
                      <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                        {u.security_admin || u.mfa_method === 'sms' ? (
                          <span className="inline-flex items-center gap-1 text-slate-500 dark:text-slate-400">
                            <LockKeyhole size={13} />
                            فقط مشاهده
                          </span>
                        ) : (
                          (Object.keys(actions) as (keyof typeof actions)[])
                            .filter((k) =>
                              k === 'enable' ? !u.mfa_method : k === 'pause' ? active : u.verified || pending,
                            )
                            .map((k) => (
                              <button
                                key={k}
                                type="button"
                                disabled={busy}
                                onClick={() => choose(u, k)}
                                className={
                                  'inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 font-medium transition hover:brightness-95 ' +
                                  (k === 'reset'
                                    ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/10 dark:text-rose-300'
                                    : k === 'pause'
                                      ? 'bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300'
                                      : 'bg-blue-50 text-blue-700 dark:bg-blue-500/10 dark:text-blue-300')
                                }
                              >
                                {k === 'reset' ? (
                                  <RotateCcw size={13} />
                                ) : k === 'pause' ? (
                                  <Pause size={13} />
                                ) : (
                                  <Power size={13} />
                                )}
                                {actions[k]}
                              </button>
                            ))
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
          {(offset > 0 || (users?.length ?? 0) > 30) && (
            <div className="flex items-center justify-between">
              <button
                type="button"
                className={neutral}
                disabled={loading || !offset}
                onClick={() => setOffset(offset - 30)}
              >
                قبلی
              </button>
              <span>صفحه {(offset / 30 + 1).toLocaleString('fa-IR')}</span>
              <button
                type="button"
                className={neutral}
                disabled={loading || (users?.length ?? 0) <= 30}
                onClick={() => setOffset(offset + 30)}
              >
                بعدی
              </button>
            </div>
          )}
        </>
      )}
      {selected && (
        <fieldset
          disabled={busy}
          className="space-y-4 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-800/40"
        >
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
          <label className="block max-w-sm space-y-1">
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
              className={neutral}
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
      <p
        className="rounded-lg bg-blue-50 px-3 py-2 text-blue-800 empty:hidden dark:bg-blue-500/10 dark:text-blue-200"
        role="status"
      >
        {notice}
      </p>
    </section>
  );
}
