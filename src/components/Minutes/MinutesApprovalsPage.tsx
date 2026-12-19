import { useCallback, useEffect, useRef, useState } from 'react';
import { CircleAlert as AlertCircle, Loader as Loader2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useLiveData, LIVE_DATA } from '../../shared/realtime/useLiveData';
import { PageHeader, ApprovalModeBadge, EmptyState, TableSkeleton } from './MinutesShared';
import { MinutesBackButton } from './MinutesBackButton';
import { supabase } from '../../lib/supabase';
import { setMinuteIdInUrl } from '../../lib/minutesNavigation';
import { formatJalaliDateForDisplay, formatJalaliTimestamp } from '../../lib/minutesDate';
import { ACTION_LABEL, STAGE_LABEL, actOnMinutesInboxItem, type ApprovalInboxRow } from './minutesInbox';

interface Props {
  onNavigate: (page: string) => void;
  currentUserId?: string;
}

export function MinutesApprovalsPage({ onNavigate, currentUserId }: Props) {
  const request = useRef(0);
  const action = useRef<string | null>(null);
  const [snapshot, setSnapshot] = useState<{ viewer: string; rows: ApprovalInboxRow[] } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actingId, setActingId] = useState<string | null>(null);

  const fetchInbox = useCallback(async () => {
    const sequence = ++request.current;
    if (!currentUserId) { setIsLoading(false); return; }
    try {
      const { data, error: loadError } = await supabase.rpc('my_pending_minutes_v2');
      if (sequence !== request.current) return;
      if (loadError) {
        setSnapshot(null);
        setError(loadError.code === 'PGRST202'
          ? 'نسخهٔ پایگاه داده برای کارتابل جدید به‌روزرسانی نشده است.'
          : 'بارگذاری کارتابل ناموفق بود. دوباره تلاش کنید.');
      } else {
        setError(null);
        setSnapshot({ viewer: currentUserId, rows: (data ?? []) as ApprovalInboxRow[] });
      }
    } catch {
      if (sequence === request.current) {
        setSnapshot(null);
        setError('ارتباط با سامانه برقرار نشد. دوباره تلاش کنید.');
      }
    } finally {
      if (sequence === request.current) setIsLoading(false);
    }
  }, [currentUserId]);

  useLiveData(LIVE_DATA.minutes, fetchInbox);
  useEffect(() => {
    setError(null);
    setIsLoading(true);
    void fetchInbox();
    return () => { request.current++; };
  }, [fetchInbox]);

  const goToDetail = (minuteId: string) => {
    setMinuteIdInUrl(minuteId);
    onNavigate('minutes-detail');
  };

  const handleAction = async (row: ApprovalInboxRow) => {
    if (action.current) return;
    if (row.stage === 'publish' && !window.confirm('این صورت‌جلسه منتشر شود؟')) return;
    action.current = row.minute_id;
    setActingId(row.minute_id);
    try {
      const result = await actOnMinutesInboxItem(row);
      if (result.ok) toast.success(result.message);
      else toast.error(result.message);
    } catch {
      toast.error('اتصال قطع شد. کارتابل را قبل از تلاش دوباره بررسی کنید.');
    } finally {
      await fetchInbox();
      action.current = null;
      setActingId(null);
    }
  };

  const rows = snapshot?.viewer === currentUserId ? snapshot?.rows ?? [] : [];
  const renderActions = (row: ApprovalInboxRow) => (
    <div className="flex flex-wrap gap-2">
      <button type="button" onClick={() => goToDetail(row.minute_id)}
        className="rounded-lg bg-blue-50 px-3 py-2 text-sm text-blue-700 dark:bg-blue-900/20 dark:text-blue-300">
        مشاهده جزئیات
      </button>
      <button type="button" disabled={!!actingId} onClick={() => void handleAction(row)}
        className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800 disabled:opacity-50 dark:bg-emerald-900/20 dark:text-emerald-300">
        {actingId === row.minute_id && <Loader2 className="h-4 w-4 animate-spin" />}
        {ACTION_LABEL[row.stage]}
      </button>
    </div>
  );

  return (
    <div dir="rtl" className="space-y-5">
      <MinutesBackButton onNavigate={onNavigate} target="minutes-hub" label="بازگشت به هاب" />
      <PageHeader title="کارتابل تأیید" description="امضا، تأیید دبیر، تأیید رئیس و انتشار صورت‌جلسات منتظر اقدام شما" />
      <div className="overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm dark:border-gray-700 dark:bg-gray-800">
        {isLoading ? <div className="p-4"><TableSkeleton rows={4} /></div> : error ? (
          <div className="flex flex-col items-center p-4">
            <EmptyState icon={<AlertCircle className="h-8 w-8" />} title="خطا در بارگذاری" description={error} />
            <button type="button" onClick={() => void fetchInbox()} className="rounded-lg bg-blue-50 px-4 py-2 text-sm text-blue-700">تلاش مجدد</button>
          </div>
        ) : !rows.length ? (
          <EmptyState title="موردی در انتظار اقدام شما نیست" description="پس از رسیدن نوبت شما در گردش تأیید، صورت‌جلسه در اینجا نمایش داده می‌شود." />
        ) : <>
          <div className="hidden overflow-x-auto lg:block">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-gray-700/50">
                <tr>{['عنوان جلسه', 'شماره صورت‌جلسه', 'تاریخ جلسه', 'ارسال‌کننده', 'مرحله', 'نسخه', 'عملیات'].map(label =>
                  <th key={label} scope="col" className="whitespace-nowrap px-4 py-3 text-right text-xs font-semibold">{label}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-gray-100 dark:divide-gray-700">
                {rows.map(row => <tr key={row.minute_id}>
                  <td className="px-4 py-3">
                    <button type="button" onClick={() => goToDetail(row.minute_id)} className="text-right font-medium text-blue-700 hover:underline dark:text-blue-300">{row.meeting_title || 'بدون عنوان'}</button>
                    {row.is_delegate && <p className="mt-1 text-xs text-gray-500">جانشین تأییدکننده: {row.original_approver_name || 'تأییدکننده'}</p>}
                  </td>
                  <td className="px-4 py-3">{row.minute_number || 'ثبت نشده'}</td>
                  <td className="px-4 py-3">{formatJalaliDateForDisplay(row.meeting_date)}</td>
                  <td className="px-4 py-3">
                    {row.sender_name || 'نامشخص'}{row.sender_is_creator_fallback && row.sender_name && ' (ثبت‌کننده)'}
                    {row.submitted_at && <p className="text-xs text-gray-500">{formatJalaliTimestamp(row.submitted_at)}</p>}
                  </td>
                  <td className="px-4 py-3"><strong>{STAGE_LABEL[row.stage]}</strong><p><ApprovalModeBadge mode={row.approval_mode} /></p></td>
                  <td className="px-4 py-3">{row.revision_number}</td>
                  <td className="px-4 py-3">{renderActions(row)}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
          <div className="divide-y divide-gray-100 dark:divide-gray-700 lg:hidden">
            {rows.map(row => <article key={row.minute_id} className="space-y-3 p-4">
              <button type="button" onClick={() => goToDetail(row.minute_id)} className="text-right font-medium text-blue-700 hover:underline dark:text-blue-300">{row.meeting_title || 'بدون عنوان'}</button>
              <div className="flex flex-wrap items-center gap-2 text-sm"><strong>{STAGE_LABEL[row.stage]}</strong><ApprovalModeBadge mode={row.approval_mode} /></div>
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div><dt>شماره صورت‌جلسه</dt><dd>{row.minute_number || 'ثبت نشده'}</dd></div>
                <div><dt>تاریخ جلسه</dt><dd>{formatJalaliDateForDisplay(row.meeting_date)}</dd></div>
                <div><dt>{row.sender_is_creator_fallback ? 'ثبت‌کننده' : 'ارسال‌کننده'}</dt><dd>{row.sender_name || 'نامشخص'}</dd></div>
                <div><dt>نسخه</dt><dd>{row.revision_number}</dd></div>
              </dl>
              {row.is_delegate && <p className="text-xs">جانشین تأییدکننده: {row.original_approver_name || 'تأییدکننده'}</p>}
              {renderActions(row)}
            </article>)}
          </div>
        </>}
      </div>
    </div>
  );
}
