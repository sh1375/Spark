import { useState, useEffect, useCallback } from 'react';
import { ShieldCheck, Loader as Loader2, RefreshCw, FlaskConical, Wrench, CircleAlert as AlertCircle } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { EdgeFunctionCallError, invokeEdgeFunctionWithTimeout } from '../../lib/invokeEdgeFunction';
import { useSecurityStepUp, SecurityStepUpModal } from '../../features/security-settings';
import toast from 'react-hot-toast';

interface DryRunSummary {
  ALREADY_SYNCED?: number;
  IDENTITY_REPAIR_REQUIRED?: number;
  AUTH_PHONE_UNCONFIRMED?: number;
  PHONE_ONLY_AUTH_ORPHAN?: number;
  PROFILE_PHONE_MISSING?: number;
  PROFILE_DUPLICATE?: number;
  INVALID_PHONE?: number;
  AUTH_USER_MISSING?: number;
  PHONE_USED_BY_OTHER_AUTH_USER?: number;
  AUTH_PHONE_CONFLICT?: number;
  SAFE_TO_SYNC?: number;
  AUTH_PROFILE_MISMATCH?: number;
  [key: string]: number | undefined;
}

interface CanaryResult {
  name?: string;
  masked_phone: string;
  success: boolean;
  status: number;
  error: string | null;
}

type IdentityDetail = { name: string; phone: string; reason: string };

interface RepairResponse {
  people?: IdentityDetail[];
  ok: boolean;
  mode: string;
  summary?: DryRunSummary;
  diagnostics?: Record<string,number>;
  canary_passed?: boolean;
  canary_result?: CanaryResult;
  total?: number;
  succeeded?: number;
  failed?: number;
  skipped?: number;
  results?: CanaryResult[];
  error?: string;
  message?: string;
}

type ConfirmAction = 'sync' | 'repair' | null;

const STATUS_LABELS: Record<string, string> = {
  ALREADY_SYNCED: 'کاملاً همگام‌شده',
  IDENTITY_REPAIR_REQUIRED: 'نیازمند ترمیم هویت',
  AUTH_PHONE_UNCONFIRMED: 'تأییدنشده (نیازمند تأیید شماره)',
  PHONE_ONLY_AUTH_ORPHAN: 'حساب یتیم موبایلی',
  PROFILE_PHONE_MISSING: 'بدون شماره پروفایل',
  PROFILE_DUPLICATE: 'شماره تکراری در پروفایل',
  INVALID_PHONE: 'شماره پروفایل نامعتبر',
  AUTH_USER_MISSING: 'فاقد حساب احراز هویت',
  PHONE_USED_BY_OTHER_AUTH_USER: 'شماره متعلق به حساب Auth دیگر',
  AUTH_PHONE_CONFLICT: 'تداخل شماره Auth و پروفایل',
  SAFE_TO_SYNC: 'آماده همگام‌سازی',
  AUTH_PROFILE_MISMATCH: 'ناهمگونی هویت Auth',
};

const STATUS_ORDER = [
  'ALREADY_SYNCED',
  'IDENTITY_REPAIR_REQUIRED',
  'AUTH_PHONE_UNCONFIRMED',
  'SAFE_TO_SYNC',
  'PHONE_ONLY_AUTH_ORPHAN',
  'PROFILE_PHONE_MISSING',
  'PROFILE_DUPLICATE',
  'INVALID_PHONE',
  'AUTH_USER_MISSING',
  'PHONE_USED_BY_OTHER_AUTH_USER',
  'AUTH_PHONE_CONFLICT',
  'AUTH_PROFILE_MISMATCH',
];

const ERROR_LABELS: Record<string, string> = {
  AUTH_ACCESS_RESTRICTED: 'نشست شما اجازه دسترسی کامل ندارد.',
  MFA_STEP_UP_REQUIRED: 'برای این عملیات، احراز هویت دومرحله‌ای و تأیید مجدد اخیر لازم است.',
  NOT_SECURITY_ADMIN: 'این ابزار فقط در اختیار مدیر امنیتی فعال است.',
  ORIGIN_NOT_ALLOWED: 'نشانی مبدأ این صفحه در فهرست مجاز نیست.',
  CLASSIFY_FAILED: 'بررسی وضعیت هویت‌های موبایلی انجام نشد.',
  RECONCILE_NOT_INSTALLED: 'تابع ترمیم نصب نشده است. فایل 05 پایگاه داده را اجرا کنید.',
  RECONCILE_DATABASE_ERROR: 'ترمیم در پایگاه داده انجام نشد. گزارش خطای تابع ترمیم را بررسی کنید.',
  RECONCILE_CONFLICT: 'تأیید قبلی، یکتایی یا مالکیت شماره احراز نشد. پروفایل و Auth را بررسی کنید.',
  CANARY_FAILED: 'آزمایش ایمن ناموفق بود؛ ترمیم گروهی متوقف شد.',
  PROFILE_PHONE_NULL: 'شماره موبایل در پروفایل ثبت نشده است.',
  INVALID_PHONE: 'قالب شماره موبایل معتبر نیست.',
  AUTH_USER_NOT_ELIGIBLE: 'حساب احراز هویت برای ترمیم واجد شرایط نیست.',
  AUTH_PHONE_CONFLICT: 'شماره Auth با شماره پروفایل تعارض دارد.',
  AUTH_PHONE_UNCONFIRMED: 'شماره موبایل حساب هنوز تأیید نشده است.',
  AUTH_UPDATE_FAILED: 'ثبت شماره موبایل در سامانه احراز هویت ناموفق بود.',
  VERIFY_MISMATCH: 'شماره در Auth ثبت شد اما تأیید نهایی با پروفایل منطبق نبود.',
  IDENTITY_VERIFY_UNAVAILABLE: 'سرویس بررسی هویت در دسترس نیست؛ هیچ تغییری اعمال نشد.',
  IDENTITY_STATE_CONFLICT: 'هویت موجود غیرعادی است و به بررسی دستی نیاز دارد.',
  IDENTITY_REPAIR_FAILED: 'ایجاد هویت موبایلی ناموفق بود.',
  GOTRUE_IDENTITY_REPAIR_UNSUPPORTED: 'سامانه Auth تغییر را پذیرفت اما هویت موبایلی ایجاد نشد.',
  IDENTITY_VERIFY_FAILED: 'تأیید نهایی هویت ناموفق بود.',
  RUNTIME_STATE_CHANGED: 'وضعیت حساب هنگام عملیات تغییر کرد و از ترمیم صرف‌نظر شد.',
  INTERNAL_ERROR: 'خطای داخلی در سرویس ترمیم رخ داد.',
  INVALID_MODE: 'نوع عملیات معتبر نیست.',
  AUDIT_WRITE_FAILED: 'ثبت گزارش امنیتی انجام نشد؛ برای جلوگیری از تغییر ثبت‌نشده، عملیات متوقف شد.',
  REQUEST_TIMEOUT: 'پاسخ سرویس بیش از حد طول کشید. هیچ نتیجه‌ای به‌عنوان موفق ثبت نشد؛ دوباره وضعیت را بررسی کنید.',
  EMPTY_RESPONSE: 'سرویس ترمیم پاسخ معتبری برنگرداند.',
  RUNTIME_CONFIG_UNAVAILABLE: 'تنظیمات مبدأهای مجاز در دسترس نیست.',
  EDGE_FUNCTION_ERROR: 'ارتباط با سرویس ترمیم برقرار نشد.',
};

function errorLabel(code?: string | null): string {
  return code ? (ERROR_LABELS[code] || 'عملیات انجام نشد؛ جزئیات در گزارش امنیتی ثبت شده است.') : 'خطای نامشخص';
}

export function IdentityRepairCard() {
  const [loading, setLoading] = useState(true);
  const [isSecurityAdmin, setIsSecurityAdmin] = useState(false);
  const [people, setPeople] = useState<IdentityDetail[]>([]);
  const [diagnostics, setDiagnostics] = useState<Record<string,number>>({});
  const [summary, setSummary] = useState<DryRunSummary | null>(null);
  const [busy, setBusy] = useState<string>('');
  const [canaryResult, setCanaryResult] = useState<CanaryResult | null>(null);
  const [syncResult, setSyncResult] = useState<RepairResponse | null>(null);
  const [repairResult, setRepairResult] = useState<RepairResponse | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [errorMessage, setErrorMessage] = useState('');

  const stepUp = useSecurityStepUp({ purpose: 'account_security_change' });

  useEffect(() => {
    void (async () => {
      try {
        const { data: userData, error: userError } = await supabase.auth.getUser();
        if (userError || !userData?.user) return;
        const { data: profile, error: profileError } = await supabase
          .from('profiles')
          .select('is_security_admin, account_status')
          .eq('user_id', userData.user.id)
          .maybeSingle();
        if (!profileError) {
          setIsSecurityAdmin(profile?.is_security_admin === true && profile?.account_status === 'ACTIVE');
        }
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const invokeBulkSync = useCallback(async (mode: string): Promise<RepairResponse | null> => {
    setErrorMessage('');
    try {
      const result = await invokeEdgeFunctionWithTimeout<RepairResponse>(
        'bulk-sync-profile-phones',
        { mode },
        mode === 'dry_run' ? 20_000 : 120_000,
      );
      if (!result.ok) throw new EdgeFunctionCallError(result.error || 'EDGE_FUNCTION_ERROR');
      return result;
    } catch (error) {
      const code = error instanceof EdgeFunctionCallError ? error.code : 'EDGE_FUNCTION_ERROR';
      if (code === 'MFA_STEP_UP_REQUIRED') throw error;
      const message = errorLabel(code);
      setErrorMessage(message);
      toast.error(message);
      return null;
    }
  }, []);

  const refreshSummary = useCallback(async () => {
    const result = await invokeBulkSync('dry_run');
    if (result?.summary) {
      setSummary(result.summary);
      setPeople(result.people ?? []);
      setDiagnostics(result.diagnostics ?? {});
    }
  }, [invokeBulkSync]);

  const handleCheckStatus = useCallback(async () => {
    setBusy('dry_run');
    setCanaryResult(null);
    setSyncResult(null);
    setRepairResult(null);
    try {
      await refreshSummary();
    } finally {
      setBusy('');
    }
  }, [refreshSummary]);

  const handleSync = useCallback(async () => {
    setConfirmAction(null);
    setBusy('execute');
    setSyncResult(null);
    setCanaryResult(null);
    try {
      const result = await stepUp.requireStepUp(() => invokeBulkSync('execute'));
      if (result) {
        setSyncResult(result);
        if ((result.failed ?? 0) > 0) {
          toast.error(`${result.failed} همگام‌سازی ناموفق`);
        } else {
          toast.success(`${result.succeeded ?? 0} شماره با Auth همگام شد`);
        }
        await refreshSummary();
      }
    } catch (error) {
      const code = error instanceof EdgeFunctionCallError ? error.code : 'EDGE_FUNCTION_ERROR';
      const message = errorLabel(code);
      setErrorMessage(message);
      toast.error(message);
    } finally {
      setBusy('');
    }
  }, [invokeBulkSync, refreshSummary, stepUp]);

  const handleCanary = useCallback(async () => {
    setBusy('identity_canary');
    setCanaryResult(null);
    try {
      const result = await stepUp.requireStepUp(() => invokeBulkSync('identity_canary'));
      if (result?.canary_result) {
        setCanaryResult(result.canary_result);
        if (result.canary_passed) toast.success('آزمایش ایمن ترمیم هویت موفق بود');
        else toast.error('آزمایش ایمن ترمیم هویت ناموفق بود');
        await refreshSummary();
      }
    } catch (error) {
      const code = error instanceof EdgeFunctionCallError ? error.code : 'EDGE_FUNCTION_ERROR';
      const message = errorLabel(code);
      setErrorMessage(message);
      toast.error(message);
    } finally {
      setBusy('');
    }
  }, [invokeBulkSync, refreshSummary, stepUp]);

  const handleRepair = useCallback(async () => {
    setConfirmAction(null);
    setBusy('identity_repair');
    setRepairResult(null);
    try {
      const result = await stepUp.requireStepUp(() => invokeBulkSync('identity_repair'));
      if (result) {
        setRepairResult(result);
        if ((result.failed ?? 0) > 0) toast.error(`${result.failed} کاربر ناموفق`);
        else if (!result.total) toast.error('حساب واجد شرایط ترمیم پیدا نشد');
        else toast.success('ترمیم هویت‌ها تکمیل شد');
        await refreshSummary();
      }
    } catch (error) {
      const code = error instanceof EdgeFunctionCallError ? error.code : 'EDGE_FUNCTION_ERROR';
      const message = errorLabel(code);
      setErrorMessage(message);
      toast.error(message);
    } finally {
      setBusy('');
    }
  }, [invokeBulkSync, refreshSummary, stepUp]);

  if (loading || !isSecurityAdmin) return null;

  const safeToSync = summary?.SAFE_TO_SYNC ?? 0;
  const repairNeeded = (summary?.IDENTITY_REPAIR_REQUIRED ?? 0) + (diagnostics.missing ?? 0) + (diagnostics.unverified ?? 0);
  const causes: Record<string,string> = {
    phone: 'شماره حساب ورود و پروفایل متفاوت است', profile: 'وضعیت یا شماره پروفایل معتبر نیست',
    unconfirmed: 'شماره حساب ورود تأیید نشده', missing: 'شماره تأیید شده، هویت موبایلی موجود نیست و قابل ترمیم است',
    multiple: 'چند هویت یا ساختار نامعتبر', owner: 'شناسه مالک با هویت یکسان نیست',
    identityPhone: 'شماره در هویت موبایلی متفاوت است', unverified: 'شماره در Auth تأیید شده و مالک و شماره یکسان‌اند، اما نشان تأیید در هویت موبایلی ثبت نشده است',
    resolver: 'هویت منطبق است اما تطبیق حساب خطا دارد', unavailable: 'جزئیات از سرویس هویت دریافت نشد',
  };

  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 p-5">
      <SecurityStepUpModal
        state={stepUp.state}
        title="تأیید امنیتی"
        description="برای اجرای این عملیات حساس، کد ۶ رقمی از برنامه احراز هویت خود را وارد کنید."
        confirmLabel="تأیید و ادامه"
        onSelectFactor={stepUp.setSelectedFactorId}
        onCodeChange={stepUp.setCode}
        onClose={stepUp.close}
        onVerify={() => { void stepUp.verify(); }}
      />

      <div className="flex items-center gap-3 mb-4">
        <div className="w-8 h-8 rounded-xl flex items-center justify-center bg-teal-50 dark:bg-teal-900/20 text-teal-600 dark:text-teal-400">
          <ShieldCheck className="w-4 h-4" />
        </div>
        <div>
          <h3 className="font-bold text-gray-800 dark:text-white">پایش و ترمیم هویت موبایلی</h3>
          <p className="text-xs text-gray-500 dark:text-gray-400">رفع ناهمگونی شماره موبایل میان پروفایل کاربر و سامانه احراز هویت</p>
        </div>
      </div>

      <div className="space-y-3">
        {!summary && !busy && !errorMessage && (
          <p className="text-sm text-gray-500 dark:text-gray-400">
            برای مشاهده وضعیت فعلی، «بررسی وضعیت» را انتخاب کنید. این بررسی هیچ تغییری در حساب‌ها ایجاد نمی‌کند.
          </p>
        )}

        {errorMessage && (
          <div role="alert" className="rounded-xl border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-900/20 px-3 py-2 text-sm text-red-700 dark:text-red-300">
            {errorMessage}
          </div>
        )}

        {summary && (
          <>
            <div className="grid grid-cols-2 gap-2">
              {STATUS_ORDER.filter(key => summary[key] !== undefined).map(key => (
                <div key={key} className="flex items-center justify-between px-3 py-2 bg-gray-50 dark:bg-gray-700/50 rounded-lg text-sm">
                  <span className="text-gray-600 dark:text-gray-300">{STATUS_LABELS[key] || 'وضعیت ناشناخته'}</span>
                  <span className="font-bold text-gray-800 dark:text-white">{summary[key] ?? 0}</span>
                </div>
              ))}
            </div>
            {!!summary.AUTH_PROFILE_MISMATCH && <div className="space-y-1 rounded-xl border p-3 text-xs leading-6">
              {Object.entries(diagnostics).map(([reason,n]) => <p key={reason}>{causes[reason] ?? causes.unavailable} · {n}</p>)}
              {!Object.keys(diagnostics).length && <p>جزئیات ناهمگونی در نسخه فعلی سرویس موجود نیست.</p>}
              {people.map((person, i) => <div key={i} className="border-t py-2 break-words">
                <strong>{person.name}</strong> · <bdi dir="ltr">{person.phone}</bdi>
                <p>{causes[person.reason] ?? causes.unavailable}</p>
                <p>{['unverified','missing'].includes(person.reason) ? 'قابل بررسی و ترمیم خودکار' : 'نیازمند بررسی دستی حساب'}</p>
              </div>)}
            </div>}
            {safeToSync > 0 && (
              <div className="rounded-xl border border-blue-100 bg-blue-50 px-3 py-2 text-xs leading-5 text-blue-700 dark:border-blue-900/40 dark:bg-blue-900/20 dark:text-blue-300">
                {safeToSync} کاربر شماره معتبر در پروفایل دارند اما شماره Auth آن‌ها هنوز ثبت نشده است. ابتدا «همگام‌سازی آماده‌ها» را اجرا کنید؛ سپس وضعیت هویت موبایلی دوباره بررسی می‌شود.
              </div>
            )}
            {safeToSync === 0 && repairNeeded > 0 && (
              <div className="rounded-xl border border-amber-100 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-700 dark:border-amber-900/40 dark:bg-amber-900/20 dark:text-amber-300">
                شماره Auth این کاربران با پروفایل منطبق است، اما هویت موبایلی ناقص است. ترمیم ابتدا روی یک حساب واقعی انجام می‌شود و فقط پس از موفقیت ادامه می‌یابد.
              </div>
            )}
          </>
        )}

        <div className="flex flex-wrap gap-2 pt-2">
          <button
            onClick={handleCheckStatus}
            disabled={Boolean(busy)}
            className="flex items-center gap-1.5 px-3 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-600 dark:text-gray-300 rounded-xl text-sm transition-colors disabled:opacity-50"
          >
            {busy === 'dry_run' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            بررسی وضعیت
          </button>
          <button
            onClick={() => setConfirmAction('sync')}
            disabled={Boolean(busy) || safeToSync === 0}
            className="flex items-center gap-1.5 px-3 py-2 bg-blue-50 hover:bg-blue-100 dark:bg-blue-900/20 dark:hover:bg-blue-900/30 text-blue-700 dark:text-blue-300 rounded-xl text-sm transition-colors disabled:opacity-50"
          >
            {busy === 'execute' ? <Loader2 className="w-4 h-4 animate-spin" /> : <RefreshCw className="w-4 h-4" />}
            همگام‌سازی آماده‌ها
          </button>
          <button
            onClick={handleCanary}
            disabled={Boolean(busy) || repairNeeded === 0}
            className="flex items-center gap-1.5 px-3 py-2 bg-amber-50 hover:bg-amber-100 dark:bg-amber-900/20 dark:hover:bg-amber-900/30 text-amber-700 dark:text-amber-400 rounded-xl text-sm transition-colors disabled:opacity-50"
          >
            {busy === 'identity_canary' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FlaskConical className="w-4 h-4" />}
            اجرای آزمایش ایمن
          </button>
          <button
            onClick={() => setConfirmAction('repair')}
            disabled={Boolean(busy) || repairNeeded === 0}
            className="flex items-center gap-1.5 px-3 py-2 bg-teal-500 hover:bg-teal-600 disabled:opacity-50 text-white rounded-xl text-sm font-medium transition-colors"
          >
            {busy === 'identity_repair' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Wrench className="w-4 h-4" />}
            ترمیم هویت‌ها
          </button>
        </div>

        {syncResult && (
          <div className="pt-3 border-t border-gray-100 dark:border-gray-700 space-y-1.5">
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300">نتیجه همگام‌سازی شماره‌ها</p>
            <div className="flex flex-wrap gap-4 text-xs text-gray-500 dark:text-gray-400">
              <span>کل: {syncResult.total ?? 0}</span>
              <span className="text-green-600 dark:text-green-400">موفق: {syncResult.succeeded ?? 0}</span>
              <span className="text-red-600 dark:text-red-400">ناموفق: {syncResult.failed ?? 0}</span>
            </div>
            {syncResult.results?.some(r => !r.success && r.error) && (
              <div className="space-y-1 mt-2">
                {syncResult.results.filter(r => !r.success && r.error).map((r, i) => (
                  <p key={i} className="text-xs text-red-600 dark:text-red-400">{errorLabel(r.error)}</p>
                ))}
              </div>
            )}
          </div>
        )}

        {canaryResult && (
          <div className="pt-3 border-t border-gray-100 dark:border-gray-700 space-y-1.5">
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300">
              نتیجه آزمایش ایمن: {canaryResult.success ? 'موفق' : 'ناموفق'}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">شماره: {canaryResult.masked_phone}</p>
            {canaryResult.error && (
              <p className="text-xs text-red-600 dark:text-red-400">خطا: {errorLabel(canaryResult.error)}</p>
            )}
          </div>
        )}

        {repairResult && (
          <div className="pt-3 border-t border-gray-100 dark:border-gray-700 space-y-1.5">
            <p className="text-sm font-medium text-gray-700 dark:text-gray-300">
              نتیجه آزمایش ایمن: {repairResult.canary_passed ? 'موفق' : 'ناموفق'}
            </p>
            <div className="flex flex-wrap gap-4 text-xs text-gray-500 dark:text-gray-400">
              <span>کل: {repairResult.total ?? 0}</span>
              <span className="text-green-600 dark:text-green-400">موفق: {repairResult.succeeded ?? 0}</span>
              <span className="text-red-600 dark:text-red-400">ناموفق: {repairResult.failed ?? 0}</span>
              {(repairResult.skipped ?? 0) > 0 && <span>ردشده: {repairResult.skipped}</span>}
            </div>
            {!!repairResult.results?.length && (
              <div className="space-y-1 mt-2">
                {repairResult.results.map((r, i) => (
                  <p key={i} className={r.success ? 'text-xs text-green-600' : 'text-xs text-red-600'}>{r.name} <bdi dir="ltr">{r.masked_phone}</bdi> · {r.success ? 'ترمیم تأیید شد' : errorLabel(r.error)}</p>
                ))}
              </div>
            )}
          </div>
        )}

        {confirmAction && (
          <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
            <div className="bg-white dark:bg-gray-800 rounded-2xl p-6 max-w-sm w-full space-y-4">
              <div className="flex items-center gap-2">
                <AlertCircle className="w-5 h-5 text-amber-500" />
                <h3 className="font-bold text-gray-800 dark:text-white">
                  {confirmAction === 'sync' ? 'تأیید همگام‌سازی شماره‌ها' : 'تأیید ترمیم گروهی هویت'}
                </h3>
              </div>
              <p className="text-sm text-gray-600 dark:text-gray-300">
                {confirmAction === 'sync'
                  ? `فقط ${safeToSync} حسابی که در وضعیت «آماده همگام‌سازی» هستند بررسی می‌شوند و شماره پروفایل آن‌ها در Auth ثبت و مجدداً تأیید می‌شود. حساب‌های دارای تعارض تغییر نمی‌کنند.`
                  : 'ابتدا هویت یک کاربر واقعی ترمیم و بررسی می‌شود. فقط در صورت موفقیت کامل، ترمیم بقیه کاربران آغاز خواهد شد.'}
              </p>
              <div className="bg-blue-50 dark:bg-blue-900/20 rounded-xl px-3 py-2 text-xs text-blue-700 dark:text-blue-300">
                پس از تأیید، کد ۶ رقمی احراز هویت دومرحله‌ای از شما خواسته می‌شود.
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setConfirmAction(null)}
                  className="flex-1 px-4 py-2 bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-600 dark:text-gray-300 rounded-xl text-sm transition-colors"
                >
                  انصراف
                </button>
                <button
                  onClick={() => { void (confirmAction === 'sync' ? handleSync() : handleRepair()); }}
                  className="flex-1 px-4 py-2 bg-teal-500 hover:bg-teal-600 text-white rounded-xl text-sm font-medium transition-colors"
                >
                  تأیید و شروع
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
