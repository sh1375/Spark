import { checkInputFile, MAX_WORKBOOK_BYTES, MAX_BACKUP_JSON_BYTES } from "../lib/fileResourceLimits";
import { decryptBackup, encryptBackup, MAX_ENCRYPTED_BACKUP_BYTES, validBackupPassword } from '../lib/backupEncryption';
import React, { useRef, useState } from 'react';
import { Download, Upload, Database, Loader as Loader2, TriangleAlert as AlertTriangle, RefreshCw, ChevronDown, ChevronUp, Info } from 'lucide-react';
import { supabase } from '../lib/supabase';
import toast from 'react-hot-toast';
import * as XLSX from '../lib/xlsxCompat';
import { TABLES, BACKUP_VERSION, PAGE_SIZE } from './Backup/tablesConfig';
import { TableRow, RestoreTableRow } from './Backup/BackupRows';
import { RestoreReport, type RestoreReportEntry } from './Backup/RestoreReport';

type Status = 'idle' | 'loading' | 'done' | 'error';
type BackupRow = Record<string, unknown>;
type DataMap = Record<string, BackupRow[]>;
type BackupMeta = { version?: string | number };
const isBackupRow = (value: unknown): value is BackupRow =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
// Audit trails can be exported but cannot be replayed via application restore.
const KNOWN_TABLES = new Set(TABLES.map(t => t.key).filter(key => key !== 'audit_log' && key !== 'minutes_audit_log'));

async function fetchAllRows(table: string): Promise<BackupRow[]> {
  const rows: BackupRow[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await supabase.functions.invoke('backup-data', { body: { table, offset, limit: PAGE_SIZE } });
    if (error || data?.ok !== true || !Array.isArray(data?.rows)) throw new Error(data?.error || error?.message || 'BACKUP_READ_FAILED');
    rows.push(...data.rows);
    if (data.rows.length < PAGE_SIZE || data.has_more === false) break;
  }
  return rows;
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click(); URL.revokeObjectURL(url);
}

function RestorePanel() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [data, setData] = useState<DataMap | null>(null);
  const [meta, setMeta] = useState<BackupMeta | null>(null);
  const [name, setName] = useState('');
  const [errorText, setErrorText] = useState('');
  const [restorePassword, setRestorePassword] = useState('');
  const [reading, setReading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const strategy = 'upsert' as const;
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [report, setReport] = useState<Record<string, RestoreReportEntry> | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const onFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || reading || running) return;
    setReading(true); setName(file.name); setErrorText(''); setData(null); setMeta(null); setReport(null);
    setSelected(new Set());
    let payload: ArrayBuffer | undefined;
    try {
      const encrypted = file.name.toLowerCase().endsWith('.sparkbackup');
      let format: 'json' | 'xlsx';
      if (encrypted) {
        checkInputFile(file, MAX_ENCRYPTED_BACKUP_BYTES);
        if (!restorePassword) throw new Error('ابتدا رمز پشتیبان را وارد کنید و سپس فایل را انتخاب کنید.');
        const decoded = await decryptBackup(await file.arrayBuffer(), restorePassword);
        format = decoded.format;
        payload = decoded.data;
      } else if (file.name.toLowerCase().endsWith('.json')) {
        checkInputFile(file, MAX_BACKUP_JSON_BYTES);
        format = 'json'; payload = await file.arrayBuffer();
      } else if (/\.xlsx?$/i.test(file.name)) {
        checkInputFile(file, MAX_WORKBOOK_BYTES);
        format = 'xlsx'; payload = await file.arrayBuffer();
      } else throw new Error('فقط فایل پشتیبان رمزگذاری‌شده، JSON و XLSX پشتیبانی می‌شوند');
      const parsed: DataMap = {};
      if (format === 'json') {
        const obj: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload));
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('فرمت JSON نامعتبر است');
        const record = obj as Record<string, unknown>;
        if (isBackupRow(record._meta)) {
          const version = record._meta.version;
          if (typeof version === 'string' || (typeof version === 'number' && Number.isFinite(version))) setMeta({ version });
        }
        for (const [key, value] of Object.entries(record)) {
          if (key === '_meta' || key === 'profiles' || !KNOWN_TABLES.has(key)) continue;
          if (!Array.isArray(value) || !value.every(isBackupRow)) throw new Error(`داده جدول ${key} معتبر نیست`);
          parsed[key] = value;
        }
      } else {
        const wb = await XLSX.read(payload, { type: 'array' });
        const labelToKey = Object.fromEntries(TABLES.map(t => [t.label.slice(0, 31), t.key]));
        for (const sheet of wb.SheetNames) {
          const key = labelToKey[sheet] ?? sheet;
          if (KNOWN_TABLES.has(key)) {
            const rows = XLSX.utils.sheet_to_json<unknown>(wb.Sheets[sheet]);
            if (!rows.every(isBackupRow)) throw new Error(`داده جدول ${key} معتبر نیست`);
            parsed[key] = rows;
          }
        }
      }
      const rowCounts=Object.values(parsed).map(rows=>rows.length);
      if(rowCounts.some(n=>n>20_000)||rowCounts.reduce((a,b)=>a+b,0)>50_000)throw new Error('تعداد رکوردهای بازیابی بیش از سقف مجاز است.');
      if (!Object.keys(parsed).length) throw new Error('هیچ جدول قابل بازیابی پیدا نشد');
      setData(parsed); setSelected(new Set(Object.keys(parsed).length === 1 ? Object.keys(parsed) : []));
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : 'خطا در خواندن فایل');
    } finally {
      if (payload) new Uint8Array(payload).fill(0);
      setRestorePassword('');
      setReading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const run = async () => {
    if (!data || selected.size !== 1) return;
    if ([...selected].some(key => (data[key]?.length ?? 0) > 1000)) {
      toast.error('حداکثر ۱۰۰۰ رکورد در یک بازیابی؛ برای بازیابی انبوه از مسیر تراکنشی سرور استفاده کنید.'); return;
    }
    setRunning(true); setReport(null);
    setStatus(Object.fromEntries([...selected].map(k => [k, 'loading' as Status])));
    try {
      const tables: DataMap = {};
      selected.forEach(k => { tables[k] = data[k] ?? []; });
      const { data: result, error } = await supabase.functions.invoke('restore-backup', { body: { tables, strategy } });
      if (error || !result || typeof result.results !== 'object' || !result.results || Array.isArray(result.results)) {
        throw new Error(result?.error || error?.message || 'RESTORE_FAILED');
      }
      const r = (result.results ?? {}) as Record<string, RestoreReportEntry>;
      setReport(r);
      const complete = (k: string) => {
        const entry = r[k];
        return Boolean(entry && entry.success === true && !entry.deleteError &&
          entry.failed === 0 && entry.skipped === 0 && entry.total === tables[k].length &&
          (entry.inserted ?? 0) + (entry.updated ?? 0) === entry.total);
      };
      setStatus(Object.fromEntries([...selected].map(k => [k, complete(k) ? 'done' : 'error'])) as Record<string, Status>);
      const rejected = Array.isArray(result.rejected_tables) ? result.rejected_tables.length : 0;
      const incomplete = [...selected].filter(k => !complete(k)).length;
      if (result.ok !== true || rejected || incomplete) {
        toast.error('بازیابی ناقص است. گزارش جداول را بررسی کنید.');
      } else {
        toast.success('بازیابی با موفقیت انجام شد');
      }
    } catch (err) {
      toast.error(`خطا در بازیابی: ${err instanceof Error ? err.message : 'نامشخص'}`);
      setStatus(Object.fromEntries([...selected].map(k => [k, 'error' as Status])));
    } finally { setRunning(false); }
  };

  const toggle = (key: string) => setSelected(prev => prev.has(key) ? new Set() : new Set([key]));

  return <div className="space-y-4 min-w-0">
    <label className="block text-xs text-gray-600 dark:text-gray-300">رمز فایل پشتیبان رمزگذاری‌شده (برای فایل‌های قدیمی اختیاری)
      <input type="password" autoComplete="off" maxLength={1024} value={restorePassword} onChange={e => setRestorePassword(e.target.value)} disabled={reading || running} className="mt-1 w-full border rounded-xl px-3 py-2 bg-transparent" />
    </label>
    <button type="button" disabled={reading || running} onClick={() => fileRef.current?.click()} className="w-full p-5 border-2 border-dashed border-gray-200 dark:border-gray-600 rounded-2xl flex flex-col items-center gap-2 hover:border-emerald-400">
      <Upload className="w-7 h-7 text-emerald-600" /><span className="text-sm break-all">{name || 'فایل پشتیبان را انتخاب کنید'}</span><span className="text-xs text-gray-400">SPARKBACKUP، JSON یا XLSX{meta?.version ? ` — نسخه ${meta.version}` : ''}</span>
    </button>
    <input ref={fileRef} type="file" accept=".sparkbackup,.json,.xlsx,.xls" className="hidden" onChange={onFile} />
    {errorText && <div className="p-3 rounded-xl bg-red-50 text-red-700 text-xs flex gap-2"><AlertTriangle className="w-4 h-4 flex-shrink-0" />{errorText}</div>}
    {data && <>
      <div className="p-3 rounded-xl border text-right">
        <b className="text-sm">ادغام (Upsert)</b>
        <p className="text-xs text-gray-500 mt-1">برای جلوگیری از بازیابی ناقص، هر بار یک جدول با حداکثر ۱۰۰۰ رکورد به‌صورت اتمیک ادغام می‌شود. بازیابی چند جدول یا جایگزینی کامل فقط از مسیر تراکنشی سرور انجام شود.</p>
      </div>
      <div className="bg-white dark:bg-gray-800 rounded-2xl border p-4 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3"><span className="text-sm">{selected.size} جدول انتخاب شده</span><div className="flex gap-2"><button onClick={() => setSelected(new Set())} className="text-xs px-3 py-1.5 bg-gray-100 rounded-lg">هیچ‌کدام</button></div></div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-80 overflow-y-auto">{Object.entries(data).map(([key, rows]) => <RestoreTableRow key={key} tableKey={key} rowCount={rows.length} selected={selected.has(key)} onToggle={() => toggle(key)} status={status[key] || 'idle'} />)}</div>
      </div>
      {report && <RestoreReport report={report} expandedTable={expanded} setExpandedTable={setExpanded} />}
      <button onClick={run} disabled={running || selected.size !== 1} className="w-full py-3 bg-emerald-500 disabled:opacity-50 text-white rounded-2xl flex justify-center items-center gap-2">{running ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}بازیابی ({selected.size} جدول)</button>
    </>}
  </div>;
}

export function BackupPanel() {
  const [selected, setSelected] = useState<Set<string>>(new Set(TABLES.map(t => t.key)));
  const [format, setFormat] = useState<'json' | 'xlsx'>('json');
  const [ backupPassword, setBackupPassword ] = useState('');
  const [ backupPasswordConfirm, setBackupPasswordConfirm ] = useState('');
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<Record<string, Status>>({});
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [restoreOpen, setRestoreOpen] = useState(false);
  const toggle = (key: string) => setSelected(prev => { const next = new Set(prev); next.has(key) ? next.delete(key) : next.add(key); return next; });

  const runBackup = async () => {
    if (!selected.size) return toast.error('حداقل یک جدول انتخاب کنید');
    if (!validBackupPassword(backupPassword) || backupPassword !== backupPasswordConfirm) {
      return toast.error('رمز مستقل پشتیبان را با حداقل ۱۲ کاراکتر و تکرار صحیح وارد کنید.');
    }
    if (!globalThis.crypto?.subtle) return toast.error('رمزنگاری پشتیبان به اتصال امن HTTPS نیاز دارد.');
    const password = backupPassword;
    setBackupPassword(''); setBackupPasswordConfirm('');
    setRunning(true); setProgress({ done: 0, total: selected.size });
    setStatus(Object.fromEntries([...selected].map(k => [k, 'loading' as Status])));
    const result: DataMap = {}; let done = 0; let failures = 0;
    for (const cfg of TABLES) {
      if (!selected.has(cfg.key)) continue;
      try { result[cfg.key] = await fetchAllRows(cfg.key); setStatus(s => ({ ...s, [cfg.key]: 'done' })); }
      catch { failures++; setStatus(s => ({ ...s, [cfg.key]: 'error' })); }
      setProgress({ done: ++done, total: selected.size });
    }
    try {
      // Never export a partial result using the normal full-backup filename.
      if (failures) {
        toast.error('پشتیبان ناقص است؛ هیچ فایل پشتیبانی ذخیره نشد.');
        return;
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const counts = Object.fromEntries(Object.entries(result).map(([k, v]) => [k, v.length]));
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      let payload: ArrayBuffer;
      if (format === 'json') {
        payload = await new Blob([JSON.stringify({ _meta: { version: BACKUP_VERSION, schema_version: 3, created_at: new Date().toISOString(), table_count: Object.keys(result).length, total_rows: total, row_counts: counts, includes_storage_files: false }, ...result })], { type: 'application/json' }).arrayBuffer();
      } else {
        const wb = XLSX.utils.book_new();
        TABLES.forEach(cfg => { if (result[cfg.key]) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(result[cfg.key]), cfg.label.slice(0, 31)); });
        payload = await (await XLSX.writeBlob(wb)).arrayBuffer();
      }
      try {
        const protectedFile = await encryptBackup(payload, format, password);
        saveBlob(protectedFile, `spark_backup_v3_${stamp}.sparkbackup`);
      } finally { new Uint8Array(payload).fill(0); }
      toast.success(`پشتیبان رمزگذاری‌شده ${Object.keys(result).length} جدول و ${total.toLocaleString('fa-IR')} ردیف ایجاد شد`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'ایجاد پشتیبان رمزگذاری‌شده ممکن نشد.');
    } finally { setRunning(false); }
  };

  return <div className="space-y-5 min-w-0" dir="rtl">
    <div className="flex items-start gap-3"><div className="w-10 h-10 rounded-xl bg-blue-100 flex items-center justify-center flex-shrink-0"><Database className="w-5 h-5 text-blue-500" /></div><div className="min-w-0"><h3 className="font-bold dark:text-white">پشتیبان‌گیری از داده‌های سامانه</h3><p className="text-sm text-gray-500">نسخه {BACKUP_VERSION} — {TABLES.length} جدول، خواندن کامل از مسیر امن ادمین</p></div></div>
    <div className="bg-white dark:bg-gray-800 rounded-2xl border p-4"><div className="grid grid-cols-1 sm:grid-cols-2 gap-3"><button onClick={() => setFormat('json')} className={`py-2.5 rounded-xl border ${format === 'json' ? 'bg-blue-500 text-white' : ''}`}>JSON داخل پشتیبان رمزگذاری‌شده</button><button onClick={() => setFormat('xlsx')} className={`py-2.5 rounded-xl border ${format === 'xlsx' ? 'bg-blue-500 text-white' : ''}`}>Excel داخل پشتیبان رمزگذاری‌شده</button></div><div className="mt-3 p-3 bg-blue-50 dark:bg-blue-900/20 rounded-xl text-xs flex items-start gap-2"><Info className="w-4 h-4 flex-shrink-0" />فایل‌های باینری Supabase Storage داخل JSON/Excel نیستند؛ پیوست‌ها به‌صورت فراداده و مسیر فایل ذخیره می‌شوند.</div></div>
    <div className="bg-white dark:bg-gray-800 rounded-2xl border p-4 min-w-0"><div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-3"><span className="text-sm">{selected.size} از {TABLES.length} جدول</span><div className="flex gap-2"><button onClick={() => setSelected(new Set(TABLES.map(t => t.key)))} className="text-xs px-3 py-1.5 bg-blue-50 rounded-lg">همه</button><button onClick={() => setSelected(new Set())} className="text-xs px-3 py-1.5 bg-gray-100 rounded-lg">هیچ‌کدام</button></div></div><div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-[28rem] overflow-y-auto">{TABLES.map(cfg => <TableRow key={cfg.key} cfg={cfg} selected={selected.has(cfg.key)} onToggle={() => toggle(cfg.key)} status={status[cfg.key] || 'idle'} />)}</div></div>
    {running && <div className="p-4 bg-blue-50 rounded-2xl text-sm">در حال پشتیبان‌گیری: {progress.done} / {progress.total}</div>}
    <div className="p-3 bg-amber-50 dark:bg-amber-900/20 rounded-xl text-xs flex items-start gap-2"><AlertTriangle className="w-4 h-4 flex-shrink-0" />پشتیبان به‌صورت رمزگذاری‌شده ذخیره می‌شود. رمز مستقل را در محل مجاز نگه دارید؛ بدون آن امکان بازیابی وجود ندارد.</div>
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <label className="text-xs">رمز مستقل پشتیبان (حداقل ۱۲ کاراکتر)
        <input type="password" autoComplete="new-password" maxLength={1024} value={backupPassword} onChange={e => setBackupPassword(e.target.value)} disabled={running} className="mt-1 w-full border rounded-xl px-3 py-2 bg-transparent" />
      </label>
      <label className="text-xs">تکرار رمز پشتیبان
        <input type="password" autoComplete="new-password" maxLength={1024} value={backupPasswordConfirm} onChange={e => setBackupPasswordConfirm(e.target.value)} disabled={running} className="mt-1 w-full border rounded-xl px-3 py-2 bg-transparent" />
      </label>
    </div>
    <button onClick={runBackup} disabled={running || !selected.size || !backupPassword || !backupPasswordConfirm} className="w-full py-3 bg-blue-500 text-white rounded-2xl disabled:opacity-50 flex justify-center items-center gap-2">{running ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}دریافت پشتیبان ({selected.size} جدول)</button>
    <div className="border-t pt-5"><button onClick={() => setRestoreOpen(v => !v)} className="w-full flex items-center gap-3 text-right"><Upload className="w-5 h-5 text-emerald-600" /><div className="flex-1"><h3 className="font-bold dark:text-white">بازیابی / وارد کردن پشتیبان</h3><p className="text-sm text-gray-500">Restore نسخه 3 با ترتیب وابستگی؛ لاگ‌های حسابرسی و توکن‌های اتصال بازگردانی نمی‌شوند</p></div>{restoreOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}</button>{restoreOpen && <div className="mt-4"><RestorePanel /></div>}</div>
  </div>;
}
