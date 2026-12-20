import { useEffect, useState } from 'react';
import { Brain, Download, Play, Save } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';

const labels = {
  temperature: 'دما (۰ تا ۲)',
  top_p: 'Top P (۰٫۰۱ تا ۱)',
  output: 'حداکثر توکن پاسخ',
  context: 'ظرفیت ورودی و پاسخ (توکن)',
  history: 'تعداد پیام‌های قبلی (۰ تا ۲۰)',
  timeout: 'مهلت پاسخ (۳ تا ۲۴۰ ثانیه)',
  daily: 'توکن روزانه',
  monthly: 'توکن ماهانه',
  requests: 'درخواست روزانه',
  rpm: 'درخواست در دقیقه',
  server_daily: 'کل توکن روزانه',
  server_rpm: 'کل درخواست در دقیقه',
  concurrency: 'درخواست هم‌زمان',
};
type Field = keyof typeof labels;
const personal = ['daily', 'monthly', 'requests', 'rpm'] as const;
type Limits = Record<(typeof personal)[number], number> & { blocked: boolean };
type Config = Record<Field, number> & {
  provider: string;
  endpoint: string;
  model: string;
  enabled: boolean;
  json_mode: boolean;
  memory: boolean;
  days: number[];
  start: string;
  end: string;
  revision: number;
  has_key: boolean;
};
type Person = { user_id: string; full_name: string; limits: Limits | null };
const columns = {
  full_name: 'کاربر',
  user_id: 'شناسه',
  model: 'مدل',
  requests: 'درخواست',
  input_tokens: 'توکن ورودی',
  output_tokens: 'توکن خروجی',
  estimated: 'تخمینی',
  failed: 'خطا',
  running: 'در جریان',
  latency: 'میانگین زمان (ms)',
};
type Row = Record<keyof typeof columns, string | number | null>;
const keys = Object.keys(columns) as (keyof Row)[];
const input =
  'mt-1 w-full rounded-lg border border-slate-300 bg-white p-2 text-sm text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white';
const button =
  'inline-flex items-center justify-center gap-2 rounded-xl border px-4 py-2 text-sm disabled:opacity-50';
const grid = 'grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3';
const errors: Record<string, string> = {
  INVALID: 'مقادیر یا آدرس مدل معتبر نیست. سقف پاسخ باید کمتر از ظرفیت مدل باشد.',
  STALE: 'تنظیمات تغییر کرده است. صفحه را دوباره بارگذاری کنید.',
  RANGE: 'بازه گزارش باید بین یک تا ۳۶۶ روز باشد.',
  FORMAT: 'مدل پاسخ JSON مورد انتظار را برنگرداند.',
  MODEL_UNAVAILABLE: 'پاسخی دریافت نشد. آدرس و مهلت اتصال را بررسی کنید.',
  AI_NOT_CONFIGURED: 'مدل یا کلید سرویس را وارد کنید.',
  UPSTREAM: 'سرویس مدل درخواست را نپذیرفت',
  QUOTA: 'سهمیه کاربر کافی نیست',
  BUSY: 'ظرفیت سرور تکمیل است',
  BLOCKED: 'دسترسی مدل برای این حساب بسته است',
};
async function api<T>(op: string, args: object = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke('spark-ai', { body: { op, ...args } });
  if (error || data?.error)
    throw Error(
      (errors[data?.error] || 'خطا در ارتباط با سرویس یا دسترسی مدیریت') +
        (data?.status ? ' (' + data.status + ')' : ''),
    );
  return data;
}
function fail(error: unknown) {
  toast.error(error instanceof Error ? error.message : 'خطای سرویس');
}
function Numbers({
  fields,
  value,
  change,
}: {
  fields: readonly Field[];
  value: Partial<Record<Field, number>>;
  change: (k: Field, n: number) => void;
}) {
  return (
    <div className={grid}>
      {fields.map((k) => (
        <label key={k}>
          {labels[k]}
          <input
            className={input}
            dir="ltr"
            type="number"
            step={['temperature', 'top_p'].includes(k) ? 0.01 : 1}
            min={k === 'temperature' || k === 'history' ? 0 : k === 'top_p' ? 0.01 : 1}
            value={Number.isNaN(value[k]) ? '' : value[k]}
            onChange={(e) => change(k, e.currentTarget.valueAsNumber)}
          />
        </label>
      ))}
    </div>
  );
}

function UserLimits({ config }: { config: Config }) {
  const [query, setQuery] = useState(''),
    [offset, setOffset] = useState(0);
  const [people, setPeople] = useState<Person[]>([]),
    [selected, setSelected] = useState<Person>();
  const [limits, setLimits] = useState<Limits>();
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => {
      api<Person[]>('users', { search: query, offset })
        .then((rows) => {
          if (live) setPeople(rows);
        })
        .catch(fail);
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, offset, version]);
  async function save(reset: boolean) {
    if (!selected) return;
    setBusy(true);
    try {
      await api('limit', { user_id: selected.user_id, limits: reset ? null : limits });
      setSelected(undefined);
      setVersion((n) => n + 1);
      toast.success('سهمیه کاربر ذخیره شد');
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      <label>
        جستجوی نام یا شناسه کاربر
        <input
          className={input}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setOffset(0);
          }}
        />
      </label>
      <div className="mt-2 max-h-52 divide-y overflow-auto rounded-xl border">
        {people.map((p) => (
          <button
            type="button"
            disabled={busy}
            key={p.user_id}
            className="flex w-full items-center justify-between p-3 text-right hover:bg-blue-50 dark:hover:bg-slate-700"
            onClick={() => {
              setSelected(p);
              setLimits(
                p.limits ?? {
                  daily: config.daily,
                  monthly: config.monthly,
                  requests: config.requests,
                  rpm: config.rpm,
                  blocked: false,
                },
              );
            }}
          >
            <span>
              {p.full_name}
              <small dir="ltr" className="block text-xs text-slate-500">
                {p.user_id}
              </small>
            </span>
            <span>{p.limits?.blocked ? 'مسدود' : p.limits ? 'اختصاصی' : 'پیش‌فرض'}</span>
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <button type="button" className={button} disabled={!offset} onClick={() => setOffset(offset - 50)}>
          قبلی
        </button>
        <button
          type="button"
          className={button}
          disabled={people.length < 50}
          onClick={() => setOffset(offset + 50)}
        >
          بعدی
        </button>
      </div>
      {selected && limits && (
        <div className="space-y-3 rounded-xl border p-4">
          <strong>
            {selected.full_name} · <bdi>{selected.user_id}</bdi>
          </strong>
          <Numbers fields={personal} value={limits} change={(k, n) => setLimits({ ...limits, [k]: n })} />
          <label className="block">
            <input
              type="checkbox"
              checked={limits.blocked}
              onChange={(e) => setLimits({ ...limits, blocked: e.target.checked })}
            />{' '}
            مسدود کردن دسترسی به مدل
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={button} onClick={() => save(false)}>
              ذخیره سهمیه
            </button>
            <button type="button" className={button} disabled={busy} onClick={() => save(true)}>
              بازگشت به پیش‌فرض
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Capacity({ saved }: { saved: Config }) {
  const [values, setValues] = useState<{ tokens: number; recent: number; active: number; failed: number }>();
  useEffect(() => {
    let live = true;
    const refresh = async () => {
      try {
        const data = await api<NonNullable<typeof values>>('capacity');
        if (live) setValues(data);
      } catch {
        if (live) setValues(undefined);
      }
    };
    void refresh();
    const timer = setInterval(refresh, 30000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  if (!values) return <p>آمار لحظه‌ای در دسترس نیست</p>;
  const metrics = [
    ['توکن امروز', values.tokens, saved.server_daily],
    ['در دقیقه اخیر', values.recent, saved.server_rpm],
    ['در حال پردازش', values.active, saved.concurrency],
    ['خطاهای امروز', values.failed, null],
  ] as const;
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {metrics.map(([label, used, limit]) => (
        <div key={label} className="rounded-xl border p-3">
          <div className="text-xs">{label}</div>
          <strong>{used.toLocaleString('fa-IR')}{limit && ' از ' + limit.toLocaleString('fa-IR')}</strong>
          {limit && <progress aria-label={label} className="block h-2 w-full" max={limit} value={used} />}
        </div>
      ))}
    </div>
  );
}

function Usage() {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tehran' }).format(new Date());
  const [from, setFrom] = useState(today),
    [to, setTo] = useState(today),
    [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false),
    [loaded, setLoaded] = useState(false);
  async function load() {
    setBusy(true);
    setLoaded(false);
    setRows([]);
    try {
      setRows(await api<Row[]>('report', { from, to }));
      setLoaded(true);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  function download() {
    const csv = [Object.values(columns), ...rows.map((row) => keys.map((k) => row[k]))]
      .map((line) =>
        line
          .map((v) => {
            const text = String(v ?? '').replace(/"/g, '""');
            return '"' + (/^\s*[=+@-]/.test(text) ? "'" : '') + text + '"';
          })
          .join(','),
      )
      .join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }));
    a.download = 'spark-usage-' + from + '-' + to + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  const total = rows.reduce((n, r) => n + Number(r.input_tokens) + Number(r.output_tokens), 0);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <label>
          از تاریخ
          <input
            type="date"
            disabled={busy}
            className={input}
            value={from}
            onChange={(e) => {
              setFrom(e.target.value);
              setLoaded(false);
            }}
          />
        </label>
        <label>
          تا تاریخ
          <input
            type="date"
            disabled={busy}
            className={input}
            value={to}
            onChange={(e) => {
              setTo(e.target.value);
              setLoaded(false);
            }}
          />
        </label>
        <button type="button" className={button} disabled={busy || !from || !to} onClick={load}>
          گزارش مصرف
        </button>
        <button type="button" className={button} disabled={!loaded || !rows.length} onClick={download}>
          <Download size={15} />
          خروجی CSV
        </button>
      </div>
      <p>زمان تهران · مصرف تخمینی شامل درخواست‌های در جریان و موارد بدون آمار قطعی مدل است.</p>
      {loaded && (
        <>
          <strong>مجموع توکن‌ها {total.toLocaleString('fa-IR')}</strong>
          <div className="max-h-96 overflow-auto">
            <table className="w-full whitespace-nowrap text-right text-xs">
              <thead>
                <tr>
                  {keys.map((k) => (
                    <th className="p-2" key={k}>
                      {columns[k]}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr className="border-t" key={i}>
                    {keys.map((k) => (
                      <td className="p-2" key={k}>
                        {r[k] ?? '—'}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

export function AiSettingsPanel() {
  const [cfg, setCfg] = useState<Config>(),
    [saved, setSaved] = useState<Config>();
  const [key, setKey] = useState(''),
    [clear, setClear] = useState(false),
    [busy, setBusy] = useState(false);
  const [tab, setTab] = useState(0),
    [result, setResult] = useState('');
  async function load() {
    const current = await api<Config>('settings');
    setCfg(current);
    setSaved(current);
    setKey('');
    setClear(false);
  }
  useEffect(() => {
    void load().catch(fail);
  }, []);
  if (!cfg || !saved)
    return (
      <button type="button" className={button} onClick={() => load().catch(fail)}>
        بارگذاری تنظیمات هوش مصنوعی
      </button>
    );
  const dirty = cfg !== saved || !!key || clear;
  function update(values: Partial<Config>) {
    setResult('');
    setCfg((v) => v && { ...v, ...values });
  }
  async function submit(test: boolean) {
    setBusy(true);
    setResult('');
    try {
      if (test) {
        const r = await api<{ ms: number }>('test');
        setResult('پاسخ معتبر مدل در ' + r.ms.toLocaleString('fa-IR') + ' میلی‌ثانیه');
      } else {
        await api('save', {
          config: cfg,
          revision: cfg?.revision,
          key: clear ? '' : key.trim() || undefined,
        });
        await load();
        toast.success('تنظیمات ذخیره شد');
      }
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      dir="rtl"
      className="min-w-0 space-y-5 rounded-2xl border bg-white p-4 text-sm leading-6 text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 sm:p-6"
    >
      <h3 className="flex items-center gap-2 text-lg font-bold">
        <Brain className="text-blue-600" />
        مدیریت هوش مصنوعی اسپارک
      </h3>
      <div data-mobile="panel-tabs" className="flex flex-wrap gap-2">
        {['اتصال و مدل', 'ظرفیت و برنامه زمانی', 'سهمیه کاربران', 'گزارش و خروجی'].map((name, i) => (
          <button
            type="button"
            key={name}
            onClick={() => setTab(i)}
            className={button + (tab === i ? ' bg-blue-700 text-white' : '')}
          >
            {name}
          </button>
        ))}
      </div>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        {tab === 0 && (
          <>
            <label>
              <input
                type="checkbox"
                checked={cfg.enabled}
                onChange={(e) => update({ enabled: e.target.checked })}
              />{' '}
              فعال‌سازی دستیار مبتنی بر مدل
            </label>
            <div className={grid}>
              <label>
                سرویس‌دهنده
                <select
                  className={input}
                  value={cfg.provider}
                  onChange={(e) => {
                    setKey('');
                    update({ provider: e.target.value, endpoint: '', model: '', enabled: false });
                  }}
                >
                  <option value="offline">آفلاین · OpenAI-compatible</option>
                  <option value="openai">OpenAI</option>
                  <option value="groq">Groq</option>
                </select>
              </label>
              {cfg.provider === 'offline' && (
                <label>
                  آدرس API داخلی
                  <input
                    dir="ltr"
                    className={input}
                    placeholder="http://192.168.1.20:1235/v1"
                    value={cfg.endpoint}
                    onChange={(e) => update({ endpoint: e.target.value })}
                  />
                </label>
              )}
              <label>
                نام دقیق مدل
                <input
                  dir="ltr"
                  className={input}
                  placeholder="model-id"
                  value={cfg.model}
                  onChange={(e) => update({ model: e.target.value })}
                />
              </label>
              <label>
                کلید API {cfg.provider === 'offline' ? '(اختیاری)' : ''}
                <input
                  className={input}
                  dir="ltr"
                  type="password"
                  autoComplete="new-password"
                  disabled={clear}
                  placeholder={saved.has_key ? '••••••••' : ''}
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                />
              </label>
            </div>
            <label>
              <input
                type="checkbox"
                checked={clear}
                onChange={(e) => {
                  setClear(e.target.checked);
                  setKey('');
                }}
              />{' '}
              حذف کلید ذخیره‌شده
            </label>
            <p className="text-xs">
              با تغییر مقصد، کلید قبلی حذف می‌شود. در حالت آفلاین IP خصوصی قابل دسترس از سرور اسپارک را وارد
              کنید. برای ارسال کلید از HTTPS استفاده کنید.
            </p>
            <Numbers
              fields={['temperature', 'top_p', 'context', 'output', 'history', 'timeout']}
              value={cfg}
              change={(k, n) => update({ [k]: n })}
            />
            <div className="flex flex-wrap gap-4">
              <label>
                <input
                  type="checkbox"
                  checked={cfg.json_mode}
                  onChange={(e) => update({ json_mode: e.target.checked })}
                />{' '}
                درخواست پاسخ JSON
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={cfg.memory}
                  onChange={(e) => update({ memory: e.target.checked })}
                />{' '}
                ارسال حافظه کاربر به مدل
              </label>
            </div>
            <p>
              برای آزمایش اولیه، مدل را غیرفعال نگه دارید، تنظیمات را ذخیره و اتصال را تست کنید. تست از سهمیه
              مدیر استفاده می‌کند.
            </p>
          </>
        )}
        {tab === 1 && (
          <>
            <Capacity saved={saved} />
            <strong>محدودیت کل درخواست‌های اسپارک به سرور مدل</strong>
            <Numbers
              fields={['server_daily', 'server_rpm', 'concurrency']}
              value={cfg}
              change={(k, n) => update({ [k]: n })}
            />
            <strong>پیش‌فرض هر کاربر</strong>
            <Numbers fields={personal} value={cfg} change={(k, n) => update({ [k]: n })} />
            <p>
              ابتدا ظرفیت ورودی و حداکثر پاسخ رزرو می‌شود. اگر مدل آمار توکن بدهد، مصرف واقعی جایگزین می‌شود.
            </p>
            <strong>روزهای شروع دسترسی به وقت تهران</strong>
            <div className="flex flex-wrap gap-4">
              {['شنبه', 'یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنجشنبه', 'جمعه'].map((name, i) => {
                const d = (i + 6) % 7;
                return (
                  <label key={name}>
                    <input
                      type="checkbox"
                      checked={cfg.days.includes(d)}
                      onChange={(e) =>
                        update({
                          days: e.target.checked ? [...cfg.days, d] : cfg.days.filter((x) => x !== d),
                        })
                      }
                    />{' '}
                    {name}
                  </label>
                );
              })}
            </div>
            <div className="flex gap-4">
              <label>
                شروع
                <input
                  className={input}
                  type="time"
                  value={cfg.start}
                  onChange={(e) => update({ start: e.target.value })}
                />
              </label>
              <label>
                پایان
                <input
                  className={input}
                  type="time"
                  value={cfg.end}
                  onChange={(e) => update({ end: e.target.value })}
                />
              </label>
            </div>
            <p>ساعت‌های برابر یعنی ۲۴ ساعت. پایان زودتر از شروع یعنی ادامه تا روز بعد.</p>
          </>
        )}
        {tab === 2 && <UserLimits config={saved} />}
        {tab === 3 && <Usage />}
      </fieldset>
      {(tab < 2 || dirty) && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={button + ' bg-blue-700 text-white'}
            disabled={busy || !dirty}
            onClick={() => submit(false)}
          >
            <Save size={16} />
            ذخیره تنظیمات مدل
          </button>
          <button type="button" className={button} disabled={busy || dirty} onClick={() => submit(true)}>
            <Play size={16} />
            تست اتصال
          </button>
          {dirty && (
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => {
                setCfg(saved);
                setKey('');
                setClear(false);
              }}
            >
              انصراف
            </button>
          )}
          <span role="status">{busy ? 'در حال اجرا…' : result}</span>
        </div>
      )}
    </section>
  );
}
