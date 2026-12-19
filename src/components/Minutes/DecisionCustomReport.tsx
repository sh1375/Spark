import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { useOrgUsers } from '../../lib/useOrgUsers';
import { formatJalaliDateForDisplay } from '../../lib/minutesDate';
import { useLiveData, LIVE_DATA } from '../../shared/realtime/useLiveData';
import { DECISION_EVENT_TYPE_LABELS, DECISION_PRIORITY_LABELS, DECISION_STATUS_LABELS } from './decisionHelpers';
import { exportDecisionExcel, makeDecisionReportTables, printDecisionReport, type ScopedReportRow } from './decisionReportExport';
import { JalaliDatePicker } from './Form/JalaliDatePicker';
import { SearchableSelect, type SearchableOption } from './Form/SearchableSelect';
import { DecisionPriorityBadge, DecisionStatusBadge, ProgressIndicator, TableSkeleton } from './MinutesShared';

const PAGE_SIZE = 25;
const EXPORT_LIMIT = 1000;
const scopeLabels = { mine: 'مصوبات من', trackable: 'مصوبات مجاز برای پیگیری' } as const;
const initial = { scope: 'mine' as keyof typeof scopeLabels, status: 'active', query: '', priority: '',
  unit_id: '', owner_id: '', follower_id: '', created_from: '', created_to: '', due_from: '', due_to: '', overdue: false };
type Filters = typeof initial;
type Report = { rows: ScopedReportRow[]; total_count: number };
const optionsForHistory = Object.entries(DECISION_EVENT_TYPE_LABELS);
const field = 'w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm dark:border-gray-600 dark:bg-gray-800';
const button = 'rounded-xl border border-gray-200 px-3 py-2 text-sm font-medium disabled:opacity-50 dark:border-gray-600';

async function fetchReport(filters: Filters, limit: number, offset: number, extra: Record<string, unknown> = {}) {
  const { data, error } = await supabase.rpc('scoped_decision_report_v1', {
    p_filters: { ...filters, ...extra }, p_limit: limit, p_offset: offset,
  });
  if (error || !data || !Array.isArray((data as unknown as Report).rows)) {
    throw new Error('خواندن گزارش ناموفق بود. دسترسی و نسخهٔ سامانه را بررسی کنید.');
  }
  return data as unknown as Report;
}

export function DecisionCustomReport() {
  const [filters, setFilters] = useState(initial);
  const [applied, setApplied] = useState(initial);
  const [page, setPage] = useState(0);
  const [report, setReport] = useState<Report>({ rows: [], total_count: 0 });
  const [running, setRunning] = useState(false);
  const [ready, setReady] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState(true);
  const [history, setHistory] = useState(false);
  const [events, setEvents] = useState<string[]>(['*']);
  const [userId, setUserId] = useState<string | null>(null);
  const [unitOptions, setUnitOptions] = useState<SearchableOption[]>([]);
  const request = useRef(0);
  const { groups, allUsers, usersById } = useOrgUsers(userId);

  useEffect(() => {
    let mounted = true;
    void supabase.auth.getUser().then(({ data }) => { if (mounted) setUserId(data.user?.id ?? null); });
    void supabase.rpc('get_minutes_decision_filter_options').then(({ data, error }) => {
      if (mounted && !error) {
        const options = (data ?? []) as {option_type: string; option_id: string; option_label: string}[];
        setUnitOptions(options.filter(x => x.option_type === 'unit').map(x => ({ value: x.option_id, label: x.option_label })));
      }
    });
    return () => { mounted = false; request.current += 1; };
  }, []);

  const run = useCallback(async (next: Filters, p: number, refresh = false) => {
    const id = ++request.current;
    if (!refresh) {
      setRunning(true);
      setExportError('');
    }
    setError('');
    try {
      const result = await fetchReport(next, PAGE_SIZE, p * PAGE_SIZE);
      if (id !== request.current) return;
      if (p && !result.rows.length && result.total_count > 0) {
        const last = Math.max(0, Math.ceil(result.total_count / PAGE_SIZE) - 1);
        const corrected = await fetchReport(next, PAGE_SIZE, last * PAGE_SIZE);
        if (id !== request.current) return;
        setReport(corrected);
        setPage(last);
      } else {
        setReport(result);
        setPage(p);
      }
      setReady(true);
    } catch (e) {
      if (id === request.current) {
        setReport({ rows: [], total_count: 0 });
        setError((e as Error).message);
      }
    } finally {
      if (id === request.current) setRunning(false);
    }
  }, []);
  useEffect(() => { void run(initial, 0); }, [run]);
  useLiveData(LIVE_DATA.minutes, async () => { if (ready && !running && !exporting) await run(applied, page, true); });

  const set = <K extends keyof Filters,>(key: K, value: Filters[K]) => setFilters(prev => ({ ...prev, [key]: value }));
  const invalidDate = Boolean((filters.created_from && filters.created_to && filters.created_from > filters.created_to)
    || (filters.due_from && filters.due_to && filters.due_from > filters.due_to));
  const pending = JSON.stringify(filters) !== JSON.stringify(applied);
  const apply = (next: Filters) => {
    setFilters(next);
    setApplied(next);
    setSelected(new Set());
    void run(next, 0);
  };
  const names = allUsers.map(u => ({ value: u.user_id, label: u.full_name || 'همکار سازمانی' }));
  if (userId && !names.some(x => x.value === userId)) names.push({ value: userId, label: 'خودم' });
  const knownUnits = new Map<string, string>(unitOptions.map(o => [o.value, o.label]));
  for (const unit of groups) if (unit.unit_id && !knownUnits.has(unit.unit_id)) knownUnits.set(unit.unit_id, unit.unit_name);
  for (const row of report.rows) if (row.responsible_unit_id && row.responsible_unit_name_snapshot && !knownUnits.has(row.responsible_unit_id)) knownUnits.set(row.responsible_unit_id, row.responsible_unit_name_snapshot);
  const units = [...knownUnits].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label, 'fa'));

  const toggle = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  async function download(format: 'excel' | 'pdf') {
    // Open synchronously so browsers do not block the print view after the fetch.
    const printWindow = format === 'pdf' ? window.open('', '_blank') : null;
    if (format === 'pdf' && !printWindow) { setExportError('برای باز کردن چاپ، پنجرهٔ بازشو را مجاز کنید.'); return; }
    if (printWindow) {
      printWindow.opener = null;
      printWindow.document.body.textContent = 'در حال آماده‌سازی گزارش…';
    }
    setExporting(true);
    setExportError('');
    try {
      if (selected.size > EXPORT_LIMIT) throw new Error('حداکثر هزار مصوبه در هر فایل؛ انتخاب را محدود کنید.');
      const result = await fetchReport(applied, EXPORT_LIMIT, 0, {
        ...(selected.size ? { decision_ids: [...selected] } : {}),
        ...(history ? { history_types: events } : {}),
      });
      if (result.total_count > EXPORT_LIMIT) throw new Error('بیش از هزار مصوبه در نتیجه است؛ فیلترها را محدود کنید.');
      if (selected.size && result.total_count !== selected.size) throw new Error('برخی انتخاب‌ها تغییر کرده‌اند یا دیگر در دسترس نیستند؛ گزارش را دوباره اجرا کنید.');
      if (!result.rows.length || result.rows.length !== result.total_count) throw new Error('نتیجهٔ کاملی برای خروجی در دسترس نیست.');
      const tables = makeDecisionReportTables(result.rows, notes, history, id => usersById[id]?.full_name || (id === userId ? 'خودم' : ''));
      if (printWindow) printDecisionReport(printWindow, tables, scopeLabels[applied.scope]);
      else await exportDecisionExcel(tables);
    } catch (e) {
      printWindow?.close();
      setExportError((e as Error).message || 'ساخت خروجی ناموفق بود.');
    } finally {
      setExporting(false);
    }
  }
  const exportDisabled = running || exporting || pending || !ready || !report.total_count || (history && !events.length);
  const pageCount = Math.max(1, Math.ceil(report.total_count / PAGE_SIZE));

  return <section dir="rtl" className="space-y-4">
    <form className="space-y-3 rounded-2xl border border-gray-200 bg-white p-3 dark:border-gray-700 dark:bg-gray-800 sm:p-5"
      onSubmit={e => { e.preventDefault(); if (!invalidDate && !running) apply(filters); }}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="space-y-1 text-sm">دامنه گزارش
          <select className={field} value={filters.scope} onChange={e => { set('scope', e.target.value as Filters['scope']); }}>
            {Object.entries(scopeLabels).map(([v, label]) => <option value={v} key={v}>{label}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-sm">جست‌وجوی عنوان و توضیحات
          <input className={field} type="search" maxLength={200} value={filters.query} onChange={e => set('query', e.target.value)} />
        </label>
        <label className="space-y-1 text-sm">وضعیت
          <select className={field} value={filters.status} onChange={e => set('status', e.target.value)}>
            <option value="active">در جریان (مثل مصوبات من)</option><option value="">همه وضعیت‌ها</option>
            {Object.entries(DECISION_STATUS_LABELS).map(([v, label]) => <option value={v} key={v}>{label}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-sm">اولویت
          <select className={field} value={filters.priority} onChange={e => set('priority', e.target.value)}>
            <option value="">همه اولویت‌ها</option>
            {Object.entries(DECISION_PRIORITY_LABELS).map(([v, label]) => <option value={v} key={v}>{label}</option>)}
          </select>
        </label>
        <div><label className="mb-1 block text-sm" htmlFor="decision-report-unit">واحد مسئول</label>
          <SearchableSelect id="decision-report-unit" value={filters.unit_id} onChange={v => set('unit_id', v)} options={units} placeholder="همه واحدهای مجاز" /></div>
        <div><label className="mb-1 block text-sm" htmlFor="decision-report-owner">مسئول اصلی</label>
          <SearchableSelect id="decision-report-owner" value={filters.owner_id} onChange={v => set('owner_id', v)} options={names} placeholder="همه مسئولان مجاز" /></div>
        <div><label className="mb-1 block text-sm" htmlFor="decision-report-follower">ثبت‌کنندهٔ پیگیری</label>
          <SearchableSelect id="decision-report-follower" value={filters.follower_id} onChange={v => set('follower_id', v)} options={names} placeholder="همه پیگیری‌کنندگان" /></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={filters.overdue} onChange={e => set('overdue', e.target.checked)} /> فقط مصوبات معوق</label>
        {([['created_from','تاریخ ثبت از'],['created_to','تاریخ ثبت تا'],['due_from','تاریخ سررسید از'],['due_to','تاریخ سررسید تا']] as const).map(([k, label]) =>
          <div key={k}><span className="mb-1 block text-sm">{label}</span>
            <JalaliDatePicker value={filters[k] || null} onChange={v => set(k, v || '')} placeholder={label} /></div>)}
      </div>
      {invalidDate && <p role="alert" className="text-sm text-red-600">تاریخ شروع نباید پس از تاریخ پایان باشد.</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={button + ' bg-blue-700 text-white'} disabled={running || exporting || invalidDate}>اجرای گزارش</button>
        <button type="button" className={button} disabled={exporting} onClick={() => apply(initial)}>بازنشانی فیلترها</button>
      </div>
    </form>
    {running && <TableSkeleton rows={5} />}
    {error && <p role="alert" className="rounded-xl bg-red-50 p-3 text-red-700">{error}</p>}
    {ready && !running && !error && <>
      <div className="space-y-3 rounded-2xl border border-gray-200 p-3 dark:border-gray-700">
        <p className="text-sm font-semibold">خروجی: {selected.size ? selected.size.toLocaleString('fa-IR') + ' مصوبهٔ انتخاب‌شده' : 'همه نتایج گزارش'}</p>
        <div className="flex flex-wrap gap-4 text-sm">
          <label><input type="checkbox" checked={notes} onChange={e => setNotes(e.target.checked)} /> توضیحات و یادداشت‌ها</label>
          <label><input type="checkbox" checked={history} onChange={e => setHistory(e.target.checked)} /> اقدامات، پیگیری‌ها و تغییر وضعیت</label>
        </div>
        {history && <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
          <label><input type="checkbox" checked={events.includes('*')} onChange={e => setEvents(e.target.checked ? ['*'] : [])} /> همه سوابق</label>
          {optionsForHistory.map(([value, label]) => <label key={value}><input type="checkbox" checked={events.includes('*') || events.includes(value)} onChange={e => {
            const previous = events.includes('*') ? optionsForHistory.map(([v]) => v) : events;
            setEvents(e.target.checked ? [...previous, value] : previous.filter(v => v !== value));
          }} /> {label}</label>)}
        </div>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={exportDisabled} onClick={() => void download('excel')}>دانلود Excel</button>
          <button type="button" className={button} disabled={exportDisabled} onClick={() => void download('pdf')}>چاپ / ذخیره PDF</button>
          {selected.size > 0 && <button type="button" className={button} onClick={() => setSelected(new Set())}>پاک‌کردن انتخاب</button>}
        </div>
        {pending && <p className="text-xs text-gray-500">برای اعمال فیلترهای جدید، دوباره گزارش را اجرا کنید.</p>}
        {exportError && <p role="alert" className="text-sm text-red-700">{exportError}</p>}
      </div>
      <p className="text-sm" aria-live="polite">تعداد نتایج: {report.total_count.toLocaleString('fa-IR')}</p>
      {report.rows.length ? <div className="divide-y rounded-2xl border border-gray-200 dark:divide-gray-700 dark:border-gray-700">
        {report.rows.map(r => <label className="grid cursor-pointer grid-cols-[auto_1fr] gap-3 p-3 sm:grid-cols-[auto_2fr_1fr] sm:items-center" key={r.id}>
          <input type="checkbox" checked={selected.has(r.id)} onChange={() => toggle(r.id)} aria-label={'انتخاب ' + r.title} />
          <span>
            <span className="block font-semibold">{r.title}</span>
            <span className="text-sm text-gray-500">{[r.minute_title, r.responsible_unit_name_snapshot, r.owner_name || (r.primary_owner_user_id && usersById[r.primary_owner_user_id]?.full_name)].filter(Boolean).join(' • ')}</span>
            {r.description && <span className="mt-1 block whitespace-pre-wrap text-sm text-gray-600 dark:text-gray-300">{r.description}</span>}
          </span>
          <span className="col-start-2 space-y-1 sm:col-start-auto">
            <span className="flex flex-wrap gap-2"><DecisionStatusBadge status={r.status} /><DecisionPriorityBadge priority={r.priority} />
              {r.overdue && <span className="text-xs text-red-600">معوق</span>}</span>
            <ProgressIndicator percent={r.progress_percent} /><span className="text-xs text-gray-500">سررسید: {formatJalaliDateForDisplay(r.due_date)}</span>
          </span>
        </label>)}
      </div> : <p className="rounded-xl border p-4 text-sm text-gray-500">مصوبه‌ای برای این فیلترها یافت نشد.</p>}
      {pageCount > 1 && <div className="flex items-center gap-3">
        <button type="button" className={button} disabled={page === 0 || pending || exporting} onClick={() => void run(applied, page - 1)}>صفحهٔ قبل</button>
        <span>{(page + 1).toLocaleString('fa-IR')} از {pageCount.toLocaleString('fa-IR')}</span>
        <button type="button" className={button} disabled={page + 1 >= pageCount || pending || exporting} onClick={() => void run(applied, page + 1)}>صفحهٔ بعد</button>
      </div>}
    </>}
  </section>;
}
