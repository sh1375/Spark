import { formatJalaliDateForDisplay, formatJalaliTimestamp } from '../../lib/minutesDate';
import { DECISION_EVENT_TYPE_LABELS, DECISION_PRIORITY_LABELS, DECISION_STATUS_LABELS } from './decisionHelpers';
import type { DecisionUpdateRow, MyDecisionRow } from './types';

export type ReportEvent = Omit<DecisionUpdateRow, 'decision_id' | 'minute_id' | 'event_metadata' | 'resolved_by_user_id'> & {
  actor_name: string | null;
  method: string | null;
  next_followup_date: string | null;
  followup_result: string | null;
};
export type ScopedReportRow = MyDecisionRow & { owner_name?: string; history: ReportEvent[] };
export type ReportCell = string | number;

export function makeDecisionReportTables(rows: ScopedReportRow[], notes: boolean, history: boolean, ownerName: (id: string) => string) {
  const mainHeaders = ['شناسه مصوبه', 'عنوان مصوبه', 'صورت‌جلسه', 'واحد مسئول', 'مسئول', 'اولویت', 'وضعیت', 'پیشرفت (درصد)', 'تاریخ ثبت', 'سررسید', 'معوق'];
  if (notes) mainHeaders.push('توضیحات', 'نتیجه بحث', 'یادداشت‌ها', 'آخرین گزارش');
  const decisions: ReportCell[][] = [mainHeaders, ...rows.map(r => {
    const row: ReportCell[] = [r.id, r.title, r.minute_title, r.responsible_unit_name_snapshot ?? '',
      r.owner_name || r.external_responsible_name_snapshot || (r.primary_owner_user_id ? ownerName(r.primary_owner_user_id) : ''),
      DECISION_PRIORITY_LABELS[r.priority] ?? r.priority, DECISION_STATUS_LABELS[r.status] ?? r.status,
      r.progress_percent ?? 0, r.created_at ? formatJalaliTimestamp(r.created_at) : '',
      r.due_date ? formatJalaliDateForDisplay(r.due_date) : '', r.overdue ? 'بله' : 'خیر'];
    if (notes) row.push(r.description ?? '', r.discussion_result ?? '', r.additional_notes ?? '', r.latest_update ?? '');
    return row;
  })];
  const statusLabel = (s: ReportEvent['new_status'] | null) => s ? (DECISION_STATUS_LABELS[s] ?? s) : '';
  const events: ReportCell[][] = [['شناسه مصوبه', 'عنوان مصوبه', 'تاریخ', 'رویداد', 'عنوان رویداد', 'ثبت‌کننده',
    'وضعیت قبلی', 'وضعیت جدید', 'پیشرفت قبلی', 'پیشرفت جدید', 'متن', 'روش پیگیری', 'نتیجه پیگیری', 'پیگیری بعدی', 'مانع مسدودکننده', 'رفع مانع']];
  if (history) for (const r of rows) for (const e of r.history) {
    events.push([r.id, r.title, formatJalaliTimestamp(e.created_at), DECISION_EVENT_TYPE_LABELS[e.event_type] ?? e.event_type,
      e.event_title ?? '', e.actor_name || ownerName(e.created_by_user_id), statusLabel(e.previous_status), statusLabel(e.new_status),
      e.previous_progress_percent ?? '', e.new_progress_percent ?? '', e.update_text ?? '', e.method ?? '', e.followup_result ?? '',
      e.next_followup_date ? formatJalaliDateForDisplay(e.next_followup_date) : '', e.is_blocking ? 'بله' : '',
      e.resolved_at ? formatJalaliTimestamp(e.resolved_at) : '']);
  }
  return [{ title: 'مصوبات', rows: decisions }, ...(history ? [{ title: 'سوابق و پیگیری‌ها', rows: events }] : [])];
}

type ReportTable = ReturnType<typeof makeDecisionReportTables>[number];

export async function exportDecisionExcel(tables: ReportTable[]) {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  for (const table of tables) {
    const sheet = wb.addWorksheet(table.title, { views: [{ state: 'frozen', ySplit: 1, rightToLeft: true }] });
    for (const values of table.rows) sheet.addRow(values); // primitive strings, never formula objects
    sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } };
    sheet.getRow(1).height = 25;
    sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: table.rows[0].length } };
    for (let n = 1; n <= table.rows[0].length; n += 1) {
      const col = sheet.getColumn(n);
      col.width = table.rows.reduce((width, row) => Math.min(42, Math.max(width, String(row[n - 1] ?? '').length + 2)), 14);
      col.alignment = { vertical: 'top', wrapText: true };
    }
  }
  const bytes = await wb.xlsx.writeBuffer();
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'spark-decisions.xlsx';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function printDecisionReport(win: Window, tables: ReportTable[], scope: string) {
  const doc = win.document;
  doc.documentElement.lang = 'fa';
  doc.documentElement.dir = 'rtl';
  doc.title = 'گزارش مصوبات اسپارک';
  const css = doc.createElement('style');
  css.textContent = '@page{size:A4;margin:13mm}body{font-family:Tahoma,Arial,sans-serif;color:#142238;font-size:11pt}article{border:1px solid #bac8d7;border-radius:6px;margin:9px 0;padding:9px;break-inside:avoid}h1,h2{color:#1e3a5f}h3{margin:0 0 6px}dl{margin:0}dt{font-weight:bold;display:inline}dd{display:inline;margin:0 5px 0 0;white-space:pre-wrap;overflow-wrap:anywhere}button{padding:8px 18px}@media print{button{display:none}}';
  doc.head.append(css);
  doc.body.replaceChildren();
  const append = (container: HTMLElement, tag: keyof HTMLElementTagNameMap, value: string) => {
    const e = doc.createElement(tag); e.textContent = value; container.append(e); return e;
  };
  const button = append(doc.body, 'button', 'چاپ / ذخیره به‌صورت PDF');
  button.addEventListener('click', () => win.print());
  append(doc.body, 'h1', doc.title);
  append(doc.body, 'p', scope + ' • ' + formatJalaliTimestamp(new Date().toISOString()));
  for (const table of tables) {
    append(doc.body, 'h2', table.title);
    const [heads, ...values] = table.rows;
    for (const row of values) {
      const card = doc.createElement('article');
      doc.body.append(card);
      append(card, 'h3', String(row[1] ?? ''));
      const dl = doc.createElement('dl');
      card.append(dl);
      row.forEach((value, i) => {
        if (i === 1 || value === '') return;
        const field = doc.createElement('div'); dl.append(field);
        append(field, 'dt', String(heads[i]) + ':');
        append(field, 'dd', String(value));
      });
    }
  }
  win.focus();
}
