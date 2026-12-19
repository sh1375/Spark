import { useEffect, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';

const labels = { database: 'پایگاه داده و API جلسات', auth: 'سرویس ورود', storage: 'ذخیره‌سازی فایل' };
type Result = { ok: boolean; checked_at: string; checks: Record<string, { ok: boolean; ms: number }> };
export default function HealthCheck() {
  const [data, setData] = useState<Result | null>(null);
  const [busy, setBusy] = useState(true);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let live = true;
    async function run() {
      setBusy(true);
      try {
        const res = await fetch('/functions/v1/spark-health', {
          cache: 'no-store',
          signal: AbortSignal.timeout(7000),
          headers: { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY },
        });
        const result = await res.json();
        if (
          ![200, 503].includes(res.status) ||
          !result.checked_at ||
          Object.keys(labels).some((k) => typeof result.checks?.[k]?.ok !== 'boolean')
        )
          throw Error();
        if (live) setData(result);
      } catch {
        if (live) setData(null);
      } finally {
        if (live) setBusy(false);
      }
    }
    void run();
    const id = setInterval(run, 30000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [refresh]);
  return (
    <main dir="rtl" className="min-h-screen bg-slate-100 px-4 py-14 text-slate-900">
      <section className="mx-auto max-w-2xl rounded-3xl bg-white p-6 shadow-sm sm:p-10">
        <header className="flex items-center justify-between gap-3">
          <h1 className="flex items-center gap-2 text-xl font-bold">
            <Activity className="text-blue-700" /> سلامت اسپارک
          </h1>
          <button
            disabled={busy}
            onClick={() => setRefresh((n) => n + 1)}
            className="rounded-xl border p-2"
            aria-label="بررسی مجدد"
          >
            <RefreshCw size={18} className={busy ? 'animate-spin' : ''} />
          </button>
        </header>
        <p
          role="status"
          className={
            'my-6 rounded-xl p-4 font-bold ' +
            (data?.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900')
          }
        >
          {data
            ? data.ok
              ? 'همه سرویس‌های بررسی‌شده در دسترس‌اند'
              : 'در یک یا چند سرویس اختلال وجود دارد'
            : busy
              ? 'در حال بررسی…'
              : 'اتصال به سرویس بررسی سلامت برقرار نشد'}
        </p>
        {Object.entries({ web: 'رابط وب', ...labels }).map(([key, title]) => {
          const item = data?.checks[key];
          const ok = key === 'web' || item?.ok;
          return (
            <div key={key} className="flex justify-between gap-3 border-b py-4">
              <span>{title}</span>
              <span className={ok ? 'text-emerald-700' : 'text-rose-700'}>
                {ok ? 'در دسترس' : item ? 'اختلال' : 'نامشخص'}{' '}
                {item && ' · ' + item.ms.toLocaleString('fa-IR') + ' میلی‌ثانیه'}
              </span>
            </div>
          );
        })}
        <footer className="mt-5 text-sm leading-7 text-slate-600">
          بررسی خودکار هر ۳۰ ثانیه
          {data && (
            <div>
              آخرین بررسی به وقت تهران{' '}
              {new Date(data.checked_at).toLocaleString('fa-IR', { timeZone: 'Asia/Tehran' })}
            </div>
          )}
          <p>این بررسی دسترسی به سرویس‌ها را می‌سنجد. ورود واقعی، ارسال پیامک و پاسخ مدل آزمایش نمی‌شوند.</p>
        </footer>
      </section>
    </main>
  );
}
