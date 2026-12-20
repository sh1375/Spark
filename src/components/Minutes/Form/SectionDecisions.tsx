import { useMemo, useState, useEffect } from 'react';
import { supabase } from '../../../lib/supabase';
import { ChevronLeft, ListChecks, Plus, Trash2 } from 'lucide-react';
import type { DraftAgendaItem, DraftDecision, OrgUnitOption, ProfileOption } from './types';
import { defaultDecision } from './defaults';
import { SelectField, TextareaField } from './fields';
import { PRIORITY_OPTIONS } from './options';
import { SearchableSelect } from './SearchableSelect';
import { JalaliDatePicker } from './JalaliDatePicker';
import { DecisionPeriodicFollowupFields } from './DecisionPeriodicFollowupFields';
import { isDueBeforeStart } from '../../../lib/minutesDate';
import { formatClauseLabel, getDraftDecisionClauses, getParentDraftDecisions } from '../decisionHierarchy';

interface SectionDecisionsProps {
  decisions: DraftDecision[];
  setDecisions: React.Dispatch<React.SetStateAction<DraftDecision[]>>;
  profiles: ProfileOption[];
  profilesLoading: boolean;
  orgUnits: OrgUnitOption[];
  orgUnitsLoading: boolean;
  agendaItems: DraftAgendaItem[];
  externalParticipants: Array<{ id: string; participantId: string | null; fullName: string; organization: string; position: string; mobile?: string }>;
  readOnly?: boolean;
  onRemoveDecision?: (decisionId: string | null) => void;
}

type DecisionFieldValue = DraftDecision[keyof DraftDecision];

function copyExecutionFields(source: DraftDecision) {
  return {
    primaryOwnerUserId: source.primaryOwnerUserId,
    relatedUnitIds: source.relatedUnitIds,
    coOwners: source.coOwners, relatedPeople: source.relatedPeople,
    responsibleUnitId: source.responsibleUnitId,
    responsibleUnitNameSnapshot: source.responsibleUnitNameSnapshot,
    priority: source.priority,
    startDate: source.startDate,
    dueDate: source.dueDate,
    requiresFollowup: source.requiresFollowup,
    followupRecurrence: source.followupRecurrence,
    followupRecipientType: source.followupRecipientType,
    nextPeriodicFollowupAt: source.nextPeriodicFollowupAt,
    latestUpdate: source.latestUpdate,
    responsiblePartyType: source.responsiblePartyType,
    externalResponsibleParticipantId: source.externalResponsibleParticipantId,
    externalResponsibleNameSnapshot: source.externalResponsibleNameSnapshot,
    externalResponsibleOrganizationSnapshot: source.externalResponsibleOrganizationSnapshot,
    externalResponsiblePositionSnapshot: source.externalResponsiblePositionSnapshot,
  } satisfies Partial<DraftDecision>;
}

export function SectionDecisions({
  decisions, setDecisions,
  profiles, profilesLoading,
  orgUnits, orgUnitsLoading,
  agendaItems,
  externalParticipants,
  readOnly,
  onRemoveDecision,
}: SectionDecisionsProps) {
  const [openDecisionId, setOpenDecisionId] = useState<string | null>(null);
  const [openClauseId, setOpenClauseId] = useState<string | null>(null);
  const [agendaPickerOpenId, setAgendaPickerOpenId] = useState<string | null>(null);

  const parents = useMemo(() => getParentDraftDecisions(decisions), [decisions]);

  const update = (id: string, field: keyof DraftDecision, value: DecisionFieldValue) =>
    setDecisions(list => list.map(row => (row.id === id ? { ...row, [field]: value } : row)));

  const addIndependent = () => {
    const newDecision = defaultDecision();
    setDecisions(list => [...list, newDecision]);
    setOpenDecisionId(newDecision.id);
  };

  const addClause = (parent: DraftDecision) => {
    if (!parent.decisionId) return;
    const siblings = getDraftDecisionClauses(decisions, parent.decisionId);
    const clause: DraftDecision = {
      ...defaultDecision(),
      parentDecisionId: parent.decisionId,
      clauseOrder: siblings.length + 1,
      meetingAgendaItemId: parent.meetingAgendaItemId,
      agendaResultId: parent.agendaResultId,
      ...(siblings.length === 0 ? copyExecutionFields(parent) : {}),
    };
    setDecisions(list => [...list.map(row => row.id===parent.id && !siblings.length
      ? {...row, coOwners: [], relatedPeople: {}, relatedUnitIds: []} : row), clause]);
    setOpenClauseId(clause.id);
  };

  const removeParent = (parent: DraftDecision) => {
    const children = getDraftDecisionClauses(decisions, parent.decisionId);
    if (onRemoveDecision) {
      for (const row of [parent, ...children]) {
        if (row.decisionId) onRemoveDecision(row.decisionId);
      }
    }
    const ids = new Set([parent.id, ...children.map(child => child.id)]);
    setDecisions(list => list.filter(row => !ids.has(row.id)));
    if (openDecisionId === parent.id) setOpenDecisionId(null);
    if (openClauseId && children.some(child => child.id === openClauseId)) setOpenClauseId(null);
    if (agendaPickerOpenId === parent.id) setAgendaPickerOpenId(null);
  };

  const removeClause = (parent: DraftDecision, clause: DraftDecision) => {
    const siblings = getDraftDecisionClauses(decisions, parent.decisionId);
    if (clause.decisionId && onRemoveDecision) onRemoveDecision(clause.decisionId);
    setDecisions(list => {
      const withoutClause = list.filter(row => row.id !== clause.id);
      const remaining = siblings.filter(row => row.id !== clause.id);
      return withoutClause.map(row => {
        if (row.id === parent.id && remaining.length === 0) {
          return { ...row, ...copyExecutionFields(clause) };
        }
        if (row.parentDecisionId === parent.decisionId) {
          const newOrder = remaining.findIndex(item => item.id === row.id) + 1;
          return newOrder > 0 ? { ...row, clauseOrder: newOrder } : row;
        }
        return row;
      });
    });
    if (openClauseId === clause.id) setOpenClauseId(null);
  };

  const [members, setMembers] = useState<Record<string,string[]> | null>(null);
  const [failed,setFailed] = useState(false);
  const [retry,setRetry] = useState(0);
  useEffect(() => {
    let current=true;
    setFailed(false);
    setMembers(null);
    void supabase.rpc('decision_directory_v1').then(({data,error})=>{
      if(current) { setFailed(!!error || !data); setMembers(data); }
    });
    return ()=>{current=false;};
  },[retry,profiles]);
  const orgUnitsDisabled = orgUnitsLoading || !!readOnly;
  const profileLabel = (profile: ProfileOption) => profile.full_name || profile.username || profile.user_id;
  const ownerOptions = profiles.map(profile => ({
    value: profile.user_id,
    label: profileLabel(profile),
    sublabel: profile.position || undefined,
  }));

  const dateErrors = useMemo(() => {
    const errors: Record<string, { due?: string }> = {};
    for (const decision of decisions) {
      if (decision.startDate && decision.dueDate && isDueBeforeStart(decision.startDate, decision.dueDate)) {
        errors[decision.id] = { due: 'مهلت انجام نمی‌تواند قبل از تاریخ شروع باشد.' };
      }
    }
    return errors;
  }, [decisions]);

  const buildResponsibleUnitOptions = (item: DraftDecision) => {
    const options: {value:string; label:string; sublabel?:string}[] = orgUnits.map(unit => ({
      value: unit.id, label: unit.name,
      sublabel: members ? ((members[unit.id]?.length ?? 0).toLocaleString('fa-IR') + ' نفر قابل انتخاب') : undefined,
    }));
    // A job title is not a unit. Offer a shortcut to its holder's verified unit.
    for (const profile of profiles) {
      const unit = orgUnits.find(u => u.id === profile.primary_unit_id);
      if (!unit || !profile.position || !members?.[unit.id]?.includes(profile.user_id)) continue;
      options.push({
        value: 'post:' + profile.user_id,
        label: profile.position + ' · ' + profileLabel(profile),
        sublabel: 'انتخاب مسئول و واحد اصلی «' + unit.name.trim() + '»',
      });
    }
    const empty = (key:string) => !!members && !key.startsWith('post:') && !members[key]?.length;
    options.sort((a,b) => Number(empty(a.value)) - Number(empty(b.value)));
    if (item.responsibleUnitId && !orgUnits.some(unit => unit.id === item.responsibleUnitId)) {
      options.push({ value: item.responsibleUnitId, label: item.responsibleUnitNameSnapshot || 'واحد حذفشده' });
    }
    return options;
  };

  const ownerUnitHint = (item: DraftDecision) => {
    if (!item.primaryOwnerUserId || !members || readOnly) return null;
    const owner = profiles.find(p => p.user_id === item.primaryOwnerUserId);
    const unit = orgUnits.find(u => u.id === owner?.primary_unit_id);
    const currentValid = (members[item.responsibleUnitId || ''] ?? []).includes(item.primaryOwnerUserId);
    if (!unit || unit.id === item.responsibleUnitId || !members[unit.id]?.includes(item.primaryOwnerUserId)) return null;
    const conflicts = (item.coOwners ?? []).filter(id => !members[unit.id].includes(id));
    return <div className="mt-2 space-y-1 text-xs leading-6">
      <p className={currentValid ? 'text-gray-500' : 'text-amber-600'}>
        واحد اصلی {owner?.full_name || 'مسئول'} در ساختار سازمانی «{unit.name.trim()}» است.
      </p>
      {conflicts.length > 0 ? <p className="text-amber-600">
        برای تغییر به این واحد ابتدا همکاران خارج از آن را بررسی کنید‌:
        {' '}{conflicts.map(id => profiles.find(p => p.user_id === id)?.full_name || 'کاربر خارج از فهرست').join('، ')}
      </p> : <button type="button" className="rounded-lg border px-3 py-2 text-teal-700 dark:text-teal-300"
        onClick={() => {
          update(item.id, 'responsibleUnitId', unit.id);
          update(item.id, 'responsibleUnitNameSnapshot', unit.name);
        }}>انتخاب واحد اصلی مسئول با حفظ همکاران</button>}
    </div>;
  };

  const availableAgendaItems = agendaItems.filter(item => item.title.trim());

  const renderExecutionFields = (item: DraftDecision, prefix: string) => (
    <>
      <div className="sm:col-span-2">
        <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">نوع مسئول</label>
        <select
          value={item.responsiblePartyType}
          onChange={event => {
            const newType = event.target.value as 'internal' | 'external';
            update(item.id, 'responsiblePartyType', newType);
            if (newType === 'internal') {
              update(item.id, 'externalResponsibleParticipantId', null);
              update(item.id, 'externalResponsibleNameSnapshot', '');
              update(item.id, 'externalResponsibleOrganizationSnapshot', '');
              update(item.id, 'externalResponsiblePositionSnapshot', '');
            } else {
              update(item.id, 'primaryOwnerUserId', '');
                update(item.id,'coOwners',[]);
                update(item.id,'responsibleUnitId',null);
                update(item.id,'responsibleUnitNameSnapshot','');
              update(item.id, 'followupRecipientType', 'secretary');
            }
          }}
          disabled={!!readOnly}
          className="w-full px-3 py-2.5 text-sm border border-gray-200 dark:border-gray-600 rounded-xl dark:bg-gray-700 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60"
        >
          <option value="internal">داخل سازمان</option>
          <option value="external">خارج سازمان</option>
        </select>
      </div>




      {item.responsiblePartyType === 'internal' && (
        <div>
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">واحد مسئول</label>
          {orgUnitsDisabled && orgUnits.length === 0 ? (
            <div className="px-3 py-2.5 text-sm text-gray-400 border border-gray-200 dark:border-gray-600 rounded-xl dark:bg-gray-700">در حال بارگذاری...</div>
          ) : (
            <SearchableSelect
              id={`${prefix}-unit-${item.id}`}
              value={item.responsibleUnitId || ''}
              options={buildResponsibleUnitOptions(item)}
              onChange={value => {
                if (value.startsWith('post:')) {
                  const person = profiles.find(p => p.user_id === value.slice(5));
                  const target = orgUnits.find(u => u.id === person?.primary_unit_id);
                  if (!person || !target || !members?.[target.id]?.includes(person.user_id)) return;
                  const remaining = (item.coOwners ?? []).filter(id => id !== person.user_id);
                  if (remaining.some(id => !members[target.id].includes(id))) {
                    window.alert('ابتدا همکارانی را که در واحد جدید نیستند از فهرست حذف کنید.');
                    return;
                  }
                  update(item.id,'responsibleUnitId',target.id);
                  update(item.id,'responsibleUnitNameSnapshot',target.name);
                  update(item.id,'primaryOwnerUserId',person.user_id);
                  update(item.id,'coOwners',remaining);
                  return;
                }
                const unitId = value || null;
                const unit = orgUnits.find(candidate => candidate.id === unitId);
                update(item.id, 'responsibleUnitId', unitId);
                  if (unitId !== item.responsibleUnitId) { update(item.id,'primaryOwnerUserId',''); update(item.id,'coOwners',[]); }
                update(item.id, 'responsibleUnitNameSnapshot', unit?.name || '');
              }}
                  placeholder="انتخاب واحد مسئول"
              searchPlaceholder="جستجوی واحد، سمت یا نام مسئول"
              emptyText="واحدی یافت نشد"
              disabled={!!readOnly}
            />
          )}
          {ownerUnitHint(item)}
        </div>
      )}

      {item.responsiblePartyType === 'internal' && <People id={prefix+'-owners-'+item.id} primary
        unit={item.responsibleUnitId || ''} members={members} options={ownerOptions} disabled={!!readOnly || profilesLoading}
        selected={[item.primaryOwnerUserId,...(item.coOwners ?? [])].filter(Boolean)}
        onChange={ids => {
          update(item.id,'primaryOwnerUserId',ids[0] ?? '');
          update(item.id,'coOwners',ids.slice(1));
        }} />}





















      {item.responsiblePartyType === 'external' && (
        <div className="sm:col-span-2">
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
            مسئول خارج سازمان <span className="text-red-500">*</span>
          </label>
          {externalParticipants.length === 0 ? (
            <div className="px-3 py-2.5 text-sm text-gray-400 border border-gray-200 dark:border-gray-600 rounded-xl dark:bg-gray-700">
              شرکت‌کننده خارج سازمانی برای این صورت‌جلسه ثبت نشده است.
            </div>
          ) : (
            <SearchableSelect
              id={`${prefix}-ext-owner-${item.id}`}
              value={item.externalResponsibleParticipantId || ''}
              options={externalParticipants.map(participant => ({
                value: participant.participantId ?? '',
                label: participant.fullName,
                sublabel: [participant.organization, participant.position, participant.mobile].filter(Boolean).join(' — '),
              }))}
              onChange={value => {
                const participant = externalParticipants.find(candidate => candidate.participantId === value);
                update(item.id, 'externalResponsibleParticipantId', value || null);
                update(item.id, 'externalResponsibleNameSnapshot', participant?.fullName || '');
                update(item.id, 'externalResponsibleOrganizationSnapshot', participant?.organization || '');
                update(item.id, 'externalResponsiblePositionSnapshot', participant?.position || '');
              }}
              placeholder="انتخاب از شرکت‌کنندگان خارج سازمان"
              searchPlaceholder="جستجو بر اساس نام..."
              emptyText="شخصی یافت نشد"
              disabled={!!readOnly}
            />
          )}
          {item.externalResponsibleNameSnapshot && !externalParticipants.some(participant => participant.participantId === item.externalResponsibleParticipantId) && (
            <div className="mt-1 text-xs text-amber-600 dark:text-amber-400">
              فرد خارجی ثبت‌شده: {item.externalResponsibleNameSnapshot}
              {item.externalResponsibleOrganizationSnapshot ? ` — ${item.externalResponsibleOrganizationSnapshot}` : ''}
            </div>
          )}
        </div>
      )}

      {failed && <button type="button" className="sm:col-span-2 text-red-600" onClick={()=>setRetry(n=>n+1)}>خواندن اعضای واحد ناموفق بود، تلاش مجدد</button>}
      <RelatedUnits key={item.id} item={item} units={orgUnits} options={ownerOptions} members={members}
        disabled={orgUnitsDisabled || profilesLoading} onChange={(ids,people)=>{
          update(item.id,'relatedUnitIds',ids);
          update(item.id,'relatedPeople',people);
        }} />
      <div>
        <label htmlFor={`${prefix}-start-${item.id}`} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">تاریخ شروع</label>
        <JalaliDatePicker
          id={`${prefix}-start-${item.id}`}
          value={item.startDate || null}
          onChange={value => update(item.id, 'startDate', value ?? '')}
          disabled={!!readOnly}
          placeholder="انتخاب تاریخ شروع"
        />
      </div>
      <div>
        <label htmlFor={`${prefix}-due-${item.id}`} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">مهلت انجام</label>
        <JalaliDatePicker
          id={`${prefix}-due-${item.id}`}
          value={item.dueDate || null}
          onChange={value => update(item.id, 'dueDate', value ?? '')}
          disabled={!!readOnly}
          minDate={item.startDate || null}
          placeholder="انتخاب مهلت انجام"
          error={dateErrors[item.id]?.due}
        />
      </div>
      <SelectField
        id={`${prefix}-priority-${item.id}`}
        label="اولویت"
        options={PRIORITY_OPTIONS}
        value={item.priority}
        onChange={value => update(item.id, 'priority', value)}
        disabled={!!readOnly}
      />
      <div className="sm:col-span-2 flex items-center gap-3">
        <label htmlFor={`${prefix}-followup-${item.id}`} className="flex items-center gap-2 cursor-pointer select-none">
          <input
            id={`${prefix}-followup-${item.id}`}
            type="checkbox"
            checked={item.requiresFollowup}
            onChange={event => update(item.id, 'requiresFollowup', event.target.checked)}
            disabled={!!readOnly || (item.followupRecurrence !== undefined && item.followupRecurrence !== 'none')}
            className="w-4 h-4 rounded accent-blue-600 disabled:opacity-60"
          />
          <span className="text-sm text-gray-700 dark:text-gray-300">نیازمند پیگیری</span>
        </label>
      </div>
      <DecisionPeriodicFollowupFields item={item} readOnly={readOnly} update={update} />
    </>
  );

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between border-b border-gray-100 dark:border-gray-700 pb-3">
        <h2 className="text-lg font-bold text-gray-900 dark:text-white">مصوبات</h2>
        {!readOnly && (
          <button type="button" onClick={addIndependent} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors">
            <Plus className="w-4 h-4" /> افزودن مصوبه
          </button>
        )}
      </div>

      {readOnly && (
        <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-900/40 rounded-xl p-3 text-sm text-blue-700 dark:text-blue-400">
          این صورت‌جلسه در وضعیت قابل ویرایش نیست؛ بخش مصوبات فقط خواندنی است.
        </div>
      )}

      {parents.length === 0 && (
        <div className="text-center py-8 text-sm text-gray-400 dark:text-gray-500">
          هیچ مصوبه‌ای ثبت نشده است. {!readOnly && 'برای افزودن روی «افزودن مصوبه» کلیک کنید.'}
        </div>
      )}

      {parents.map((item, index) => {
        const isOpen = openDecisionId === item.id;
        const isAgendaPickerOpen = agendaPickerOpenId === item.id;
        const clauses = getDraftDecisionClauses(decisions, item.decisionId);
        return (
          <div key={item.id} className="border border-gray-200 dark:border-gray-600 rounded-2xl overflow-visible">
            <button
              type="button"
              onClick={() => setOpenDecisionId(isOpen ? null : item.id)}
              className={`w-full flex items-center gap-3 px-4 py-3 bg-gray-50 dark:bg-gray-700/50 hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors text-right ${isOpen ? 'rounded-t-2xl' : 'rounded-2xl'}`}
            >
              <ChevronLeft className={`w-4 h-4 text-gray-400 transition-transform ${isOpen ? '-rotate-90' : ''}`} />
              <span className="text-sm font-semibold text-gray-700 dark:text-gray-300">مصوبه {index + 1}</span>
              {item.title && <span className="text-sm text-gray-500 dark:text-gray-400 truncate flex-1 text-right">— {item.title}</span>}
              {clauses.length > 0 && <span className="text-xs text-blue-600 dark:text-blue-400">{clauses.length.toLocaleString('fa-IR')} بند</span>}
              <div className="flex-1" />
              {!readOnly && (
                <span
                  role="button"
                  tabIndex={0}
                  onClick={event => { event.stopPropagation(); removeParent(item); }}
                  onKeyDown={event => { if (event.key === 'Enter') { event.stopPropagation(); removeParent(item); } }}
                  className="p-1 rounded-lg text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                  aria-label="حذف مصوبه"
                >
                  <Trash2 className="w-4 h-4" />
                </span>
              )}
            </button>

            {isOpen && (
              <div className="p-4 space-y-5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="sm:col-span-2">
                    <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">عنوان مصوبه</label>
                    <div className="flex items-center gap-1">
                      <input
                        id={`dec-title-${item.id}`}
                        type="text"
                        placeholder="عنوان مصوبه را وارد کنید"
                        value={item.title}
                        onChange={event => update(item.id, 'title', event.target.value)}
                        disabled={!!readOnly}
                        className="flex-1 px-3 py-2.5 text-sm border border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500/40 dark:bg-gray-700 dark:text-white disabled:opacity-60"
                      />
                      {!readOnly && availableAgendaItems.length > 0 && (
                        <div className="relative">
                          <button type="button" title="انتخاب عنوان از دستور جلسات" onClick={() => setAgendaPickerOpenId(isAgendaPickerOpen ? null : item.id)} className="p-2.5 rounded-xl border border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 hover:text-blue-600 dark:hover:text-blue-400 transition-colors">
                            <ListChecks className="w-4 h-4" />
                          </button>
                          {isAgendaPickerOpen && (
                            <div className="absolute left-0 top-full mt-1 z-50 w-72 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-600 rounded-xl shadow-lg overflow-hidden">
                              <div className="px-3 py-2 text-xs font-medium text-gray-500 dark:text-gray-400 border-b border-gray-100 dark:border-gray-700">انتخاب عنوان از دستور جلسات</div>
                              <ul className="max-h-48 overflow-y-auto divide-y divide-gray-50 dark:divide-gray-700">
                                {availableAgendaItems.map((agenda, agendaIndex) => (
                                  <li key={agenda.id}>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        update(item.id, 'title', agenda.title);
                                        update(item.id, 'meetingAgendaItemId', agenda.meetingAgendaItemId || null);
                                        setAgendaPickerOpenId(null);
                                      }}
                                      className="w-full text-right px-3 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors"
                                    >
                                      <span className="text-xs text-gray-400 dark:text-gray-500 ml-1">{agendaIndex + 1}.</span>{agenda.title}
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <TextareaField id={`dec-desc-${item.id}`} label="متن مصوبه" rows={3} value={item.description} onChange={value => update(item.id, 'description', value)} />
                  </div>

                  {clauses.length === 0 ? renderExecutionFields(item, 'dec') : (
                    <div className="sm:col-span-2 rounded-xl border border-blue-100 bg-blue-50/70 p-3 text-xs text-blue-700 dark:border-blue-900/40 dark:bg-blue-900/20 dark:text-blue-300">
                      این مصوبه دارای بند اجرایی است؛ مسئول، واحد، زمان‌بندی، اولویت و وضعیت اجرایی در سطح بندها مدیریت می‌شود.
                    </div>
                  )}
                </div>

                <div className="border-t border-gray-100 dark:border-gray-700 pt-4 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-gray-800 dark:text-gray-200">بندهای اجرایی</h3>
                      <p className="mt-0.5 text-xs text-gray-400">هر بند مسئول و زمان‌بندی مستقل دارد و در شمارش مصوبات، مصوبه جداگانه محسوب نمی‌شود.</p>
                    </div>
                    {!readOnly && (
                      <button type="button" onClick={() => addClause(item)} className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg border border-blue-200 px-3 py-1.5 text-xs font-medium text-blue-600 hover:bg-blue-50 dark:border-blue-800 dark:text-blue-400 dark:hover:bg-blue-900/20">
                        <Plus className="w-3.5 h-3.5" /> افزودن بند
                      </button>
                    )}
                  </div>

                  {clauses.map(clause => {
                    const isClauseOpen = openClauseId === clause.id;
                    return (
                      <div key={clause.id} className="rounded-xl border border-gray-200 bg-gray-50/50 dark:border-gray-700 dark:bg-gray-800/50">
                        <button
                          type="button"
                          onClick={() => setOpenClauseId(isClauseOpen ? null : clause.id)}
                          className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-right transition-colors hover:bg-gray-100 dark:hover:bg-gray-700/60"
                        >
                          <ChevronLeft className={`h-4 w-4 flex-shrink-0 text-gray-400 transition-transform ${isClauseOpen ? '-rotate-90' : ''}`} />
                          <span className="flex-shrink-0 text-sm font-semibold text-gray-700 dark:text-gray-300">{formatClauseLabel(clause.clauseOrder)}</span>
                          <span className="min-w-0 flex-1 truncate text-sm text-gray-500 dark:text-gray-400">
                            {clause.title || 'متن بند وارد نشده است'}
                          </span>
                          {!readOnly && (
                            <span
                              role="button"
                              tabIndex={0}
                              onClick={event => { event.stopPropagation(); removeClause(item, clause); }}
                              onKeyDown={event => { if (event.key === 'Enter') { event.stopPropagation(); removeClause(item, clause); } }}
                              className="rounded-lg p-1.5 text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                              aria-label="حذف بند"
                            >
                              <Trash2 className="h-4 w-4" />
                            </span>
                          )}
                        </button>

                        {isClauseOpen && (
                          <div className="grid grid-cols-1 gap-3 border-t border-gray-200 p-3 dark:border-gray-700 sm:grid-cols-2">
                            <div className="sm:col-span-2">
                              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">متن بند <span className="text-red-500">*</span></label>
                              <textarea
                                value={clause.title}
                                onChange={event => update(clause.id, 'title', event.target.value)}
                                disabled={!!readOnly}
                                rows={3}
                                placeholder="متن بند اجرایی را وارد کنید"
                                className="w-full resize-y rounded-xl border border-gray-200 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500/40 dark:border-gray-600 dark:bg-gray-700 dark:text-white disabled:opacity-60"
                              />
                            </div>
                            {renderExecutionFields(clause, 'clause')}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

type MemberProps = {
  members: Record<string,string[]> | null;
  options: {value:string; label:string; sublabel?:string}[];
  disabled: boolean;
};

function People({unit,members,options,selected,onChange,disabled,id,primary}: MemberProps & {
  unit:string; selected:string[]; onChange:(ids:string[])=>void; id:string; primary?:boolean;
}) {
  const valid = new Set(members?.[unit] ?? []);
  const byId = new Map(options.map(p => [p.value,p]));
  const available = Array.from(valid).flatMap(id => {
    const person = byId.get(id);
    return person && !selected.includes(id) ? [person] : [];
  });
  return <div className="min-w-0 space-y-1">
    <div className="text-sm font-medium">{primary ? 'همکار مسئول *' : 'همکار مرتبط'}</div>
    <SearchableSelect id={id} value="" options={available} disabled={disabled || !unit || !members}
      onChange={value => { if (value && !selected.includes(value)) onChange([...selected,value]); }}
      placeholder={!unit ? 'ابتدا واحد را انتخاب کنید' : !members ? 'در انتظار فهرست اعضا' : '＋ افزودن همکار'}
      searchPlaceholder="جستجوی رئیس، اعضا و زیرمجموعه‌ها" emptyText="عضو دیگری برای این واحد یافت نشد" />
    {unit && members && !valid.size && <p className="text-xs text-amber-600">فرد فعالی پیدا نشد. اگر عنوان سمت را جستجو کرده‌اید، گزینه دارای نام فرد و واحد اصلی را انتخاب کنید.</p>}
    {primary && <p className="text-xs">نفر اول مسئول اجراست. سایر افراد فقط تسک خود را به‌روز می‌کنند.</p>}
    {selected.map((person,index) => <div key={person} className="flex items-center gap-2 rounded-lg bg-slate-100 px-2 py-1 text-xs dark:bg-slate-700">
      <span className="min-w-0 flex-1 break-words">{options.find(o => o.value===person)?.label || 'کاربر خارج از فهرست'}
        {primary && (index===0 ? ' · مسئول اصلی اجرا' : ' · تسک شخصی')}
        {members && !valid.has(person) && <span className="text-amber-600"> · عضویت در اداره یا زیرمجموعه‌های آن تأیید نشد</span>}
      </span>
      {primary && index>0 && <button type="button" disabled={disabled} onClick={() => onChange([person,...selected.filter(x=>x!==person)])}>مسئول اصلی شود</button>}
      <button type="button" disabled={disabled} aria-label="حذف همکار" className="px-2 text-lg" onClick={() => onChange(selected.filter(x=>x!==person))}>×</button>
    </div>)}
  </div>;
}

function RelatedUnits({item,units,onChange,...props}: MemberProps & {
  item: DraftDecision; units: OrgUnitOption[];
  onChange:(units:string[], people:Record<string,string[]>)=>void;
}) {
  const ids = item.relatedUnitIds ?? [];
  const people = item.relatedPeople ?? {};
  const [adding,setAdding] = useState(false);
  const rows = adding || !ids.length ? [...ids,''] : ids;
  return <div className="sm:col-span-2 space-y-3 rounded-xl border p-3 dark:border-gray-700">
    <p className="text-xs leading-6">پس از انتشار، تمام اعضای مستقیم و مدیر هر واحد مرتبط می‌توانند مصوبه را ببینند. از زیرمجموعه‌ها فقط همکاران انتخاب‌شده دسترسی می‌گیرند.</p>
    {rows.map((unit,i) => <div key={unit || 'new'} className="grid gap-3 sm:grid-cols-2">
      <div className="min-w-0 space-y-1">
        <div className="text-sm font-medium">واحد همکار مرتبط {Number(i+1).toLocaleString('fa-IR')}</div>
        <SearchableSelect id={item.id+'-unit-'+i} value={unit} disabled={props.disabled}
          options={units.filter(u => u.id===unit || !ids.includes(u.id)).map(u=>({value:u.id,label:u.name}))}
          placeholder="انتخاب واحد مرتبط" searchPlaceholder="نام واحد" onChange={value=>{
            if (value===unit || (value && ids.includes(value))) return;
            const next = {...people};
            delete next[unit];
            const list = [...ids];
            list.splice(i,1,...(value ? [value] : []));
            onChange(list,next);
            setAdding(false);
          }} />
        {unit && <button type="button" disabled={props.disabled} className="text-xs text-red-600" onClick={()=>{
          const next = {...people}; delete next[unit]; onChange(ids.filter(x=>x!==unit),next);
        }}>حذف واحد و همکاران آن</button>}
      </div>
      <People {...props} id={item.id+'-people-'+i} unit={unit} selected={people[unit] ?? []}
        onChange={list=>onChange(ids,{...people,[unit]:list})} />
    </div>)}
    {ids.length>0 && !props.disabled && <button type="button" className="text-sm font-medium text-teal-700 dark:text-teal-300"
      onClick={()=>setAdding(!adding)}>{adding ? 'انصراف' : '＋ افزودن واحد مرتبط دیگر'}</button>}
  </div>;
}
