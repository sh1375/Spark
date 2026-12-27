import { dispatchRecurringMeetingDelivery } from './dispatchRecurringMeetingDelivery';
import { supabase } from '../../../lib/supabase';

type AtomicClient = { rpc(name: string, args: Record<string, unknown>): Promise<{ data: string[] | null; error: { message: string } | null }> };
type AgendaRecord = { id?: string; title: string; presenter?: string | null; duration_minutes?: number | null; description?: string | null; source_decision_id?: string | null };

// Preserve a valid stable item ID. Otherwise the DB allocates one inside the
// transaction, so retrying the same operation never changes the receipt hash.
function normalizeAgenda(items: object[]) {
  return (items as AgendaRecord[]).map(item => ({
    id: item.id && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.id) ? item.id : null,
    title: item.title,
    presenter: item.presenter ?? null,
    duration_minutes: item.duration_minutes ?? null,
    description: item.description ?? null,
    source_decision_id: item.source_decision_id ?? null,
  }));
}
async function commit(operationId: string, records: object[], participants: string[], agenda: object[], pattern: string, series: boolean): Promise<string[]> {
  const { data, error } = await (supabase as unknown as AtomicClient).rpc('spark_commit_meeting_v1', {
    p_operation_id: operationId, p_records: records, p_participants: participants,
    p_items: normalizeAgenda(agenda), p_pattern: pattern, p_series: series,
  });
  if (error) throw new Error(error.message.includes('OPERATION_CONFLICT')
    ? 'این درخواست قبلاً با اطلاعات دیگری ثبت شده است؛ پیش از ثبت مجدد، تقویم را بررسی کنید.'
    : 'ثبت جلسه و جزئیات آن انجام نشد. لطفاً مجدداً تلاش کنید.');
  if (!data?.length) throw new Error('ثبت جلسه تأیید نشد');
  return data;
}
export async function createMeetingSeries(operationId: string, records: object[], agenda: object[], pattern: string): Promise<string[]> {
  const data = await commit(operationId, records, [], agenda, pattern, true);
  await dispatchRecurringMeetingDelivery(operationId);
  return data;
}
export async function createSingleMeetingAtomic(operationId: string, record: object, participants: string[], agenda: object[]): Promise<{id:string}> {
  const data = await commit(operationId, [record], participants, agenda, '', false);
  return { id: data[0] };
}
