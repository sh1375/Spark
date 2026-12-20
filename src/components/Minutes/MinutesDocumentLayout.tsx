import { useState } from 'react';
import type { MinutesDocumentData } from './MinutesDocumentData';
import { DASH, orDash, chunkArray, formatConfidentiality, APPROVAL_STATUS_LABELS, faDateTime } from './MinutesDocumentData';
import { gregorianToJalaliDate, toPersianDigits } from '../../lib/minutesDate';
import { formatClauseLabel } from './decisionHierarchy';
import './minutes-print.css';

const FONT_SIZE_PX: Record<string, string> = {
  small: '12px',
  medium: '14px',
  large: '16px',
};

interface MinutesDocumentLayoutProps {
  data: MinutesDocumentData;
  variant: 'print' | 'preview';
}

const PRESENT_STATUSES = new Set(['present', 'online', 'late']);

function jalaliDateDisplay(value: string | null | undefined): string {
  if (!value) return DASH;
  const j = gregorianToJalaliDate(value);
  return j ? toPersianDigits(j) : toPersianDigits(value);
}

export function MinutesDocumentLayout({ data, variant }: MinutesDocumentLayoutProps) {
  const { minute, internalParts, externalParts, agendaItems, decisions, logoUrl, config } = data;
  const [logoError, setLogoError] = useState(false);

  const cfg = config;
  const headerTitle = cfg?.headerTitle ?? 'صورت‌جلسه';
  const orgName = cfg?.orgName ?? '';
  const subtitle = cfg?.subtitle ?? '';
  const footerText = cfg?.footerText ?? 'پایان صورت‌جلسه';
  const showLogo = cfg?.showLogo ?? true;
  const showParticipants = cfg?.showParticipants ?? true;
  const showConfidentiality = cfg?.showConfidentiality ?? true;
  const showDecisions = cfg?.showDecisions ?? true;
  const showApprovers = cfg?.showApprovers ?? true;
  const showNotes = cfg?.showNotes ?? true;
  const showAbsentees = cfg?.showAbsentees ?? true;
  const showAgenda = cfg?.showAgenda ?? true;
  const fontSize = cfg?.fontSize ?? 'medium';

  const presentNames: string[] = [];
  const absentNames: string[] = [];

  for (const p of internalParts) {
    const status = p.attendance_status;
    if (status && PRESENT_STATUSES.has(status)) {
      const name = p.delegate_name || p.name_snapshot;
      presentNames.push(name);
    } else if (status === 'absent') {
      absentNames.push(p.name_snapshot);
    }
  }
  for (const p of externalParts) {
    const status = p.attendance_status;
    if (status && PRESENT_STATUSES.has(status)) {
      presentNames.push(p.full_name);
    } else if (status === 'absent') {
      absentNames.push(p.full_name);
    }
  }

  const allSigners = [
    ...internalParts.filter(p => p.is_signatory).map(p => ({
      id: p.id,
      name: p.name_snapshot,
      sub: p.org_unit_name_snapshot || DASH,
    })),
    ...externalParts.filter(p => p.is_signatory).map(p => ({
      id: p.id,
      name: p.full_name,
      sub: p.organization || DASH,
    })),
  ];

  const previewSignCols = allSigners.length <= 1 ? 1 : Math.min(allSigners.length, 6);
  const previewSignRows = chunkArray(allSigners, previewSignCols);

  // Print footer prioritizes width before creating another row to keep the
  // repeated footer compact and minimize unnecessary page growth.
  const printSignCols = allSigners.length <= 6
    ? Math.max(allSigners.length, 1)
    : allSigners.length <= 12
      ? 6
      : 8;
  const printSignRows = chunkArray(allSigners, printSignCols);
  const printFooterDense = allSigners.length > 12;

  const rootClass = variant === 'print' ? 'minutes-print-root' : 'minutes-preview-root';

  return (
    <div className={rootClass} dir="rtl" style={{ fontSize: FONT_SIZE_PX[fontSize] || '14px' }}>
      {variant === 'preview' && (
        <div className="mp-print-hint">
          برای خروجی بدون آدرس صفحه، گزینه Headers and footers مرورگر را غیرفعال کنید.
        </div>
      )}

      <div className="mp-doc">
        <div className="mp-header">
          {showLogo && (
            <div className="mp-header-logo">
              {logoUrl && !logoError ? (
                <img
                  src={logoUrl}
                  alt="لوگو سازمان"
                  className="mp-logo"
                  onError={() => setLogoError(true)}
                />
              ) : (
                <div className="mp-logo-placeholder">محل لوگو</div>
              )}
            </div>
          )}
          <div className="mp-header-center">
            <h1>{headerTitle}</h1>
            {orgName && <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">{orgName}</p>}
            {subtitle && <p className="text-xs text-gray-500 dark:text-gray-500 mt-0.5">{subtitle}</p>}
          </div>
          <div className="mp-header-date">
            <span className="mp-label">تاریخ: </span>
            <span className="mp-value">{minute.meeting_date_snapshot ? jalaliDateDisplay(minute.meeting_date_snapshot) : DASH}</span>
          </div>
        </div>

        <div className="mp-section mp-no-break">
          <h2 className="mp-section-title">مشخصات جلسه</h2>
          <div className="mp-info-row-full">
            <span className="mp-label">عنوان جلسه:</span>
            <span className="mp-value">{orDash(minute.meeting_title_snapshot)}</span>
          </div>
          {showAbsentees ? (
            <div className="mp-info-row-two">
              <div className="mp-field">
                <span className="mp-label">حاضرین جلسه:</span>
                <span className="mp-value">{presentNames.length > 0 ? presentNames.join('، ') : DASH}</span>
              </div>
              <div className="mp-field">
                <span className="mp-label">غایبین جلسه:</span>
                <span className="mp-value">{absentNames.length > 0 ? absentNames.join('، ') : DASH}</span>
              </div>
            </div>
          ) : (
            <div className="mp-info-row-full">
              <span className="mp-label">حاضرین جلسه:</span>
              <span className="mp-value">{presentNames.length > 0 ? presentNames.join('، ') : DASH}</span>
            </div>
          )}
          <div className="mp-info-row-three">
            <div className="mp-field">
              <span className="mp-label">محل جلسه:</span>
              <span className="mp-value">{orDash(minute.meeting_location_snapshot)}</span>
            </div>
            <div className="mp-field">
              <span className="mp-label">دبیر جلسه:</span>
              <span className="mp-value">{orDash(minute.secretary_name_snapshot)}</span>
            </div>
            <div className="mp-field">
              <span className="mp-label">رئیس جلسه:</span>
              <span className="mp-value">{orDash(minute.chair_name_snapshot)}</span>
            </div>
          </div>
          {showConfidentiality && (
            <div className="mp-info-row-full">
              <span className="mp-label">سطح محرمانگی:</span>
              <span className="mp-value">{formatConfidentiality(minute.confidentiality)}</span>
            </div>
          )}
        </div>

        {showAgenda && (
          <div className="mp-section">
            <h2 className="mp-section-title">دستور جلسات</h2>
            {agendaItems.length === 0 ? (
              <p className="mp-item-row">{DASH}</p>
            ) : (
              <ol className="mp-agenda-list">
                {agendaItems.map(item => (
                  <li key={item.id} className="mp-agenda-list-item">
                    {toPersianDigits(String(item.order))}. {item.title}
                  </li>
                ))}
              </ol>
            )}
          </div>
        )}

        {showDecisions && (
          <div className="mp-section">
            <h2 className="mp-section-title">مصوبات</h2>
            {decisions.length === 0 ? (
              <p className="mp-item-row">{DASH}</p>
            ) : (
              decisions.map((d, i) => {
                const mainText = d.description || d.title || DASH;
                return (
                  <div key={d.id} className="mp-decision-item">
                    <div className="mp-item-title">
                      مصوبه {toPersianDigits(String(i + 1))} ـ {mainText}
                    </div>
                    {d.related && <div style={{ overflowWrap: 'anywhere' }}>واحدهای مرتبط / همکار‌: {d.related}</div>}
                    {d.clauses.length === 0 ? (
                      <div className="mp-decision-meta">
                        <div className="mp-decision-field">
                          <span className="mp-item-label">واحد مسئول: </span>
                          <span>{orDash(d.responsibleUnitName)}</span>
                        </div>
                        <div className="mp-decision-field">
                          <span className="mp-item-label">مهلت انجام: </span>
                          <span>{d.dueDate ? jalaliDateDisplay(d.dueDate) : DASH}</span>
                        </div>
                      </div>
                    ) : (
                      <div style={{ marginTop: '10px', paddingRight: '14px' }}>
                        {d.clauses.map(clause => (
                          <div key={clause.id} className="mp-decision-item mp-no-break" style={{ marginBottom: '8px' }}>
                            <div className="mp-item-title">
                              {formatClauseLabel(clause.order)} ـ {clause.text || DASH}
                            </div>
                            <div className="mp-decision-meta">
                              <div className="mp-decision-field">
                                <span className="mp-item-label">واحد مسئول: </span>
                                <span>{orDash(clause.responsibleUnitName)}</span>
                                {clause.related && <div style={{ overflowWrap: 'anywhere' }}>واحدهای مرتبط / همکار‌: {clause.related}</div>}
                              </div>
                              <div className="mp-decision-field">
                                <span className="mp-item-label">مهلت انجام: </span>
                                <span>{clause.dueDate ? jalaliDateDisplay(clause.dueDate) : DASH}</span>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {variant === 'preview' && showParticipants && allSigners.length > 0 && (
          <div className="mp-section">
            <h2 className="mp-section-title">امضاکنندگان صورت‌جلسه و محل امضا</h2>
            {previewSignRows.map((row, rowIdx) => (
              <div key={rowIdx} className="mp-sign-grid" style={{ gridTemplateColumns: `repeat(${previewSignCols}, 1fr)` }}>
                {row.map(s => (
                  <div key={s.id} className="mp-sign-box">
                    <div className="mp-sign-name">{s.name}</div>
                    <div className="mp-sign-sub">{s.sub}</div>
                    <div className="mp-sign-space" />
                  </div>
                ))}
              </div>
            ))}
          </div>
        )}

        {showApprovers && data.approvals.length > 0 && (
          <div className="mp-section mp-no-break">
            <h2 className="mp-section-title">تأییدکنندگان سیستمی</h2>
            <table className="mp-approver-table">
              <thead>
                <tr>
                  <th>نام تأییدکننده</th>
                  <th>وضعیت تأیید</th>
                  <th>تاریخ تأیید</th>
                </tr>
              </thead>
              <tbody>
                {data.approvals.map(a => (
                  <tr key={a.id}>
                    <td>{orDash(a.approver_name)}</td>
                    <td>{APPROVAL_STATUS_LABELS[a.status] || a.status}</td>
                    <td>{faDateTime(a.approved_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {showNotes && minute.notes && (
          <div className="mp-section mp-no-break">
            <h2 className="mp-section-title">یادداشت</h2>
            <p className="mp-item-row" style={{ whiteSpace: 'pre-wrap' }}>{minute.notes}</p>
          </div>
        )}

        <div className="mp-end-note">{footerText}</div>
      </div>

      {variant === 'print' && showParticipants && allSigners.length > 0 && (
        <div className={`mp-print-signature-footer${printFooterDense ? ' mp-print-signature-footer--dense' : ''}`}>
          <div className="mp-print-signature-title">امضاکنندگان صورت‌جلسه</div>
          <div
            className="mp-print-signature-grid"
            style={{ gridTemplateColumns: `repeat(${printSignCols}, minmax(0, 1fr))` }}
          >
            {printSignRows.flat().map(signer => (
              <div key={signer.id} className="mp-print-signature-item">
                <div className="mp-print-signature-space" />
                <div className="mp-print-signature-name">{signer.name}</div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
