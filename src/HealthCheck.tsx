import { useEffect, useState } from 'react';
import { Activity, CheckCircle2, CircleAlert, Clock3, Code2, Database, Globe2, HardDrive, KeyRound, RefreshCw, ShieldCheck } from 'lucide-react';

const endpoint = '/functions/v1/spark-health';
const services = [
  { key: 'database', title: 'پایگاه داده و API جلسات', detail: 'دسترسی به داده‌ها', icon: Database },
  { key: 'auth', title: 'سرویس ورود', detail: 'دسترسی به سرویس احراز هویت', icon: KeyRound },
  { key: 'storage', title: 'ذخیره‌سازی فایل', detail: 'دسترسی به سرویس نگهداری پیوست‌ها', icon: HardDrive },
] as const;
type Check = { ok: boolean; ms: number };
type Result = { ok: boolean; checked_at: string; checks: Record<string, Check> };

export default function HealthCheck() {
  const [data, setData] = useState<Result | null>(null);
  const [busy, setBusy] = useState(true);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    let active: AbortController | null = null;
    async function run() {
      if (active) return;
      const controller = new AbortController();
      active = controller;
      const timeout = window.setTimeout(() => controller.abort(), 7000);
      setBusy(true);
      try {
        const res = await fetch(endpoint, { cache: 'no-store', credentials: 'omit', signal: controller.signal });
        const result = await res.json();
        if (
          ![200, 503].includes(res.status) ||
          typeof result.ok !== 'boolean' || result.ok !== (res.status === 200) ||
          typeof result.checked_at !== 'string' || !Number.isFinite(Date.parse(result.checked_at)) ||
          services.some(({ key }) => typeof result.checks?.[key]?.ok !== 'boolean' ||
            !Number.isFinite(result.checks[key].ms) || result.checks[key].ms < 0) ||
          result.ok !== services.every(({ key }) => result.checks[key].ok)
        ) throw new Error('Invalid health response');
        if (live) setData(result);
      } catch {
        if (live) setData(null);
      } finally {
        window.clearTimeout(timeout);
        active = null;
        if (live) setBusy(false);
      }
    }
    void run();
    const id = window.setInterval(run, 30000);
    return () => { live = false; active?.abort(); window.clearInterval(id); };
  }, [refresh]);

  const status = busy && !data ? 'checking' : !data ? 'unknown' : data.ok ? 'healthy' : 'unhealthy';
  const summary = {
    checking: 'در حال بررسی سلامت سرویس‌ها…',
    unknown: 'وضعیت سلامت نامشخص است',
    healthy: 'سرویس‌های بررسی‌شده در دسترس‌اند',
    unhealthy: 'در یک یا چند سرویس اختلال وجود دارد',
  }[status];
  const cards = [
    { key: 'web', title: 'رابط وب', detail: 'صفحه وضعیت بارگذاری شده است', icon: Globe2, ok: true, ms: undefined },
    ...services.map(service => ({ ...service, ok: data?.checks[service.key].ok, ms: data?.checks[service.key].ms })),
  ];
  return (
    <main dir="rtl" className="min-h-[100dvh] bg-[#041315] px-4 py-8 text-slate-100 sm:py-14">
      <section className="mx-auto max-w-3xl">
        <header className="mb-8 flex flex-wrap items-center justify-between gap-5">
          <div className="flex items-center gap-3">
            <img src="/logo-ui.webp" alt="Spark" width={52} height={52}/>
            <div><p className="text-sm font-bold text-teal-300" dir="ltr">Spark · Status</p><h1 className="text-xl font-bold sm:text-2xl">سلامت سامانه</h1></div>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href={endpoint} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 rounded-xl border border-teal-800 bg-teal-950 px-3 py-2 text-sm text-teal-200"><Code2 size={17}/> JSON</a>
            <button type="button" disabled={busy} onClick={() => setRefresh(n => n + 1)} className="inline-flex items-center gap-2 rounded-xl border border-slate-700 px-3 py-2 text-sm disabled:opacity-60"><RefreshCw size={17} className={busy ? 'motion-safe:animate-spin' : ''}/> بررسی مجدد</button>
          </div>
        </header>
        <div role="status" aria-live="polite" className={`mb-5 flex items-center gap-4 rounded-2xl border p-5 sm:p-6 ${status === 'healthy' ? 'border-teal-700 bg-teal-950/60' : status === 'unhealthy' ? 'border-rose-700 bg-rose-950/30' : 'border-slate-700 bg-slate-900/60'}`}>
          {status === 'healthy' ? <CheckCircle2 className="shrink-0 text-teal-300" size={32}/> : status === 'unhealthy' ? <CircleAlert className="shrink-0 text-rose-300" size={32}/> : <Activity className="shrink-0 text-slate-300" size={32}/>}
          <div><h2 className="text-base font-bold sm:text-lg">{summary}</h2><p className="mt-1 text-sm leading-6 text-slate-300">{data ? `${services.filter(({key}) => data.checks[key].ok).length.toLocaleString('fa-IR')} از ۳ سرویس پاسخگو` : 'برای مشاهده وضعیت، پاسخ سرویس سلامت ضروری است.'}</p></div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {cards.map(({key,title,detail,icon:Icon,ok,ms}) => (
            <article key={key} className="rounded-2xl border border-slate-700/70 bg-[#0a2225] p-5">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3"><Icon className="shrink-0 text-teal-300" size={21}/><h3 className="font-semibold">{title}</h3></div>
                <span className={`inline-flex shrink-0 items-center gap-1 text-xs font-medium ${ok === true ? 'text-teal-300' : ok === false ? 'text-rose-300' : 'text-slate-400'}`}><span aria-hidden="true" className="h-2 w-2 rounded-full bg-current"/>{ok === true ? 'در دسترس' : ok === false ? 'اختلال' : 'نامشخص'}</span>
              </div>
              <p className="mt-3 text-xs leading-6 text-slate-400">{detail}</p>
              {ms !== undefined && <p className="mt-2 text-sm text-slate-300">زمان پاسخ <b dir="ltr">{ms.toLocaleString('fa-IR')} ms</b></p>}
            </article>
          ))}
        </div>
        <footer className="mt-6 space-y-3 rounded-xl border border-slate-800 bg-slate-950/40 p-4 text-sm leading-7 text-slate-400">
          <div className="flex items-start gap-2"><Clock3 size={17} className="mt-1 shrink-0 text-teal-400"/><div>بررسی خودکار هر ۳۰ ثانیه{data && <div>آخرین بررسی (تهران): {new Date(data.checked_at).toLocaleString('fa-IR', {timeZone:'Asia/Tehran'})}</div>}</div></div>
          <div className="flex items-start gap-2"><ShieldCheck size={17} className="mt-1 shrink-0 text-teal-400"/><p>این صفحه فقط دسترسی به سرویس‌های مشخص‌شده را می‌سنجد؛ ورود واقعی، ارسال پیامک، اسکن فایل و سایر گردش‌کارها را آزمایش نمی‌کند.</p></div>
        </footer>
        <a href="/" className="mt-6 inline-block text-sm text-teal-300 underline underline-offset-4">بازگشت به سامانه</a>
      </section>
    </main>
  );
}
