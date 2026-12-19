import { supabase } from '../../lib/supabase';
import type { ApprovalMode } from './types';

export type InboxStage = 'signatory' | 'secretary' | 'chair' | 'publish';

export interface ApprovalInboxRow {
  approval_id: string;
  minute_id: string;
  revision_number: number;
  meeting_title: string | null;
  meeting_date: string | null;
  minute_number: string | null;
  approval_mode: ApprovalMode;
  submitted_at: string | null;
  updated_at: string;
  stage: InboxStage;
  sender_name: string | null;
  sender_is_creator_fallback: boolean;
  is_delegate: boolean;
  original_approver_name: string | null;
}

export const STAGE_LABEL: Record<InboxStage, string> = {
  signatory: 'در انتظار امضا',
  secretary: 'در انتظار تأیید دبیر',
  chair: 'در انتظار تأیید رئیس',
  publish: 'آماده انتشار',
};

export const ACTION_LABEL: Record<InboxStage, string> = {
  signatory: 'ثبت امضا',
  secretary: 'تأیید دبیر',
  chair: 'تأیید رئیس',
  publish: 'انتشار',
};

const SUCCESS: Record<InboxStage, string> = {
  signatory: 'تأیید شما ثبت شد.',
  secretary: 'تأیید دبیر ثبت و صورت‌جلسه به رئیس ارجاع شد.',
  chair: 'تأیید رئیس ثبت شد. صورت‌جلسه آماده انتشار است.',
  publish: 'صورت‌جلسه منتشر شد.',
};

const FAILURE: Record<string, string> = {
  MINUTES_VERSION_CONFLICT: 'صورت‌جلسه تغییر کرده است. وضعیت تازهٔ کارتابل را بررسی کنید.',
  REVISION_NOT_CURRENT: 'این نسخه دیگر معتبر نیست.',
  MINUTES_INVALID_STAGE: 'این مرحله دیگر در انتظار اقدام شما نیست.',
  MINUTES_NO_PERMISSION: 'شما مجاز به انجام این مرحله نیستید.',
  NOT_AN_APPROVER: 'شما تأییدکنندهٔ این صورت‌جلسه نیستید.',
  APPROVAL_NOT_PENDING: 'تأیید قبلاً ثبت شده یا باطل شده است.',
};

export async function actOnMinutesInboxItem(row: Pick<ApprovalInboxRow, 'minute_id' | 'revision_number' | 'updated_at' | 'stage'>) {
  const result = row.stage === 'signatory'
    ? await supabase.rpc('approve_minute_revision', {
      p_minute_id: row.minute_id, p_revision_number: row.revision_number,
    })
    : await supabase.rpc('minutes_inbox_step_v2', {
      p_minute_id: row.minute_id, p_revision_number: row.revision_number,
      p_expected_updated_at: row.updated_at, p_stage: row.stage,
    });
  if (result.error || result.data?.success !== true) return {
    ok: false,
    message: FAILURE[result.data?.error_code] ?? 'عملیات انجام نشد. وضعیت تازهٔ کارتابل را بررسی کنید.',
  };
  return { ok: true, message: SUCCESS[row.stage] };
}
