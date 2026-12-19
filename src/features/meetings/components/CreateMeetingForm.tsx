import { useHistoryOverlay, useNavigationDraft } from '../../../app/navigation/navigationGuards';
import { useLiveData, LIVE_DATA } from '../../../shared/realtime/useLiveData';
import { createMeetingSeries } from '../services/createMeetingSeries';
import {
  useEffect,
  useRef,
  useState,
} from 'react';
import {
  getCurrentAuthUserId,
  signInWithPassword,
} from '../../auth';
import { logAudit } from '../../../lib/audit';
import { X } from 'lucide-react';
import toast from 'react-hot-toast';
import moment from 'moment-jalaali';
import { ContactEmail } from '../../../types';
import type { AgendaItem } from '../../../types';
import type { MeetingFormPrefillData } from '../types/meetingForm';
import { useOrgUsers } from '../../../lib/useOrgUsers';
import {
  fetchMeetingContacts,
  createExternalMeetingContact,
  saveRepresentativeMeetingContact,
} from '../repositories/meetingContactsRepository';
import {
  fetchMeetingAgendaItems,
  insertMeetingAgendaItems,
  replaceMeetingAgendaItems,
} from '../repositories/meetingAgendaRepository';
import { fetchMeetingPeoplePrefill } from '../repositories/meetingPrefillRepository';
import {
  createPrimaryMeeting,
  updatePrimaryMeeting,
} from '../repositories/meetingPersistenceRepository';
import { buildMeetingPersistenceRecord } from '../builders/buildMeetingPersistenceRecord';
import {
  buildRecurringMeetingRecords,
} from '../builders/buildRecurringMeetingRecords';
import { insertMeetingParticipantSnapshots } from '../repositories/meetingParticipantsRepository';
import { MeetingFormAuthFallback } from './CreateMeetingForm/MeetingFormAuthFallback';
import { RepresentativeContactField } from './CreateMeetingForm/RepresentativeContactField';
import { ExternalParticipantsField } from './CreateMeetingForm/ExternalParticipantsField';
import { ExternalInformeesSection } from '../../../components/CalendarMeetingForm/ExternalInformeesSection';
import { AgendaEditor } from './CreateMeetingForm/AgendaEditor';
import { RecurrenceFields } from './CreateMeetingForm/RecurrenceFields';
import { MeetingCoreFields } from './CreateMeetingForm/MeetingCoreFields';
import { MeetingPeopleFields } from './CreateMeetingForm/MeetingPeopleFields';
import { MeetingMetadataFields } from './CreateMeetingForm/MeetingMetadataFields';
import { MeetingManagerField } from './CreateMeetingForm/MeetingManagerField';
import { MeetingReminderField } from './CreateMeetingForm/MeetingReminderField';
import { MeetingFormActions } from './CreateMeetingForm/MeetingFormActions';
import { mapOrgGroupsToMultiSelectGroups } from '../../../lib/orgUserOptions';

interface CalendarEntry {
  id: string;
  name: string;
  color: string;
  type: 'private' | 'public' | 'shared';
}

interface CreateMeetingFormProps {
  currentUserId?: string | null;
  onSuccess: (subject?: string, isUpdate?: boolean) => void;
  onCancel?: () => void;
  calendars?: CalendarEntry[];
  prefillData?: MeetingFormPrefillData | null;
}

function getErrorMessage(
  error: unknown
): string | undefined {
  if (
    typeof error === 'object' &&
    error !== null &&
    'message' in error &&
    typeof error.message === 'string'
  ) {
    return error.message;
  }

  return undefined;
}

export function CreateMeetingForm({ currentUserId: providedCurrentUserId = null, onSuccess, onCancel, prefillData, calendars = [] }: CreateMeetingFormProps) {
  const [loading, setLoading] = useState(false);
  const draft = useNavigationDraft(loading);
  const canCancel = () => !loading && draft.confirm();
  useHistoryOverlay(Boolean(onCancel), () => onCancel?.(), canCancel);

  const [userId, setUserId] = useState<string | null>(providedCurrentUserId);

  // گروه‌بندی کاربران بر اساس واحد سازمانی
  const { groups: orgGroups, allUsers } = useOrgUsers(userId);

  const systemUserGroups = mapOrgGroupsToMultiSelectGroups(orgGroups);

  const allUsersRef = useRef(allUsers);

  const [showAuthError, setShowAuthError] = useState(false);
  const [isSignUp, setIsSignUp] = useState(false);
  const [authForm, setAuthForm] = useState({ email: '', password: '' });

  const [subject, setSubject] = useState('');
  const [requestDuration, setRequestDuration] = useState('1 ساعت');
  const [requestJalaaliDate, setRequestJalaaliDate] = useState('');
  const [location, setLocation] = useState('');
  const [representative, setRepresentative] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [priority, setPriority] = useState('medium');
  const [statusType, setStatusType] = useState('requested');
  const [saveContact, setSaveContact] = useState(false);
  // true when rep+phone were loaded from contacts (hide save checkbox)
  const [repFromContacts, setRepFromContacts] = useState(false);

  // Contact picker for representative
  const [allContacts, setAllContacts] = useState<ContactEmail[]>([]);

  // Participants (system users)
  const [selectedParticipants, setSelectedParticipants] = useState<{ id: string; name: string }[]>([]);

  // Notify users
  const [selectedNotifyUsers, setSelectedNotifyUsers] = useState<{ id: string; name: string }[]>([]);

  // External participants
  const [contacts, setContacts] = useState<ContactEmail[]>([]);
  const [selectedExternal, setSelectedExternal] = useState<string[]>([]);
  const [newExternalName, setNewExternalName] = useState('');
  const [newExternalPhone, setNewExternalPhone] = useState('');
  const [newExternalCompany, setNewExternalCompany] = useState('');
  const [newExternalPosition, setNewExternalPosition] = useState('');
  const [showAddExternal, setShowAddExternal] = useState(false);

  const [selectedExternalInformees, setSelectedExternalInformees] = useState<string[]>([]);
  const [externalInformeeSearch, setExternalInformeeSearch] = useState('');
  const [showExternalInformeeDropdown, setShowExternalInformeeDropdown] = useState(false);
  const externalInformeeSearchRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const closeDropdown = (event: MouseEvent) => {
      if (externalInformeeSearchRef.current && !externalInformeeSearchRef.current.contains(event.target as Node)) {
        setShowExternalInformeeDropdown(false);
      }
    };
    document.addEventListener('mousedown', closeDropdown);
    return () => document.removeEventListener('mousedown', closeDropdown);
  }, []);

  // Repeat
  const seriesOperationRef = useRef(crypto.randomUUID());
  const [repeatEnabled, setRepeatEnabled] = useState(false);
  const [repeatType, setRepeatType] = useState<'weekly' | 'monthly'>('weekly');
  const [repeatInterval, setRepeatInterval] = useState(1);
  const [repeatEndDate, setRepeatEndDate] = useState('');
  const [repeatWeekday, setRepeatWeekday] = useState(0);
  const [repeatMonthlyMode, setRepeatMonthlyMode] = useState<'specific' | 'first' | 'last'>('specific');
  const [repeatMonthlyWeekday, setRepeatMonthlyWeekday] = useState(0);

  // Reminder
  const [reminderMinutes, setReminderMinutes] = useState<number>(15);

  // Agenda
  const [agendaEnabled, setAgendaEnabled] = useState(false);
  const [agendaItems, setAgendaItems] = useState<Omit<AgendaItem, 'id' | 'meeting_id' | 'created_at'>[]>([]);

  // Meeting manager
  const [meetingManager, setMeetingManager] = useState<string>('');

  // Calendar scheduling
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [scheduleDate, setScheduleDate] = useState<{ jy: number; jm: number; jd: number } | null>(null);
  const [isSchedulingFromCalendar, setIsSchedulingFromCalendar] = useState(false);
  const [prefillMeetingId, setPrefillMeetingId] = useState<string | null>(null);
  const [selectedCalendarId, setSelectedCalendarId] = useState<string>('');

  useEffect(() => {
    const getUser = async () => {
      const currentUserId =
        providedCurrentUserId ??
        await getCurrentAuthUserId();

      if (currentUserId) {
        setUserId(currentUserId);
        setShowAuthError(false);

        try {
          const contactsData =
            await fetchMeetingContacts(
              currentUserId
            );

          setContacts(contactsData);
          setAllContacts(contactsData);
        } catch (error) {
          console.error(
            'Error fetching contacts:',
            error
          );
        }
      } else { setShowAuthError(true); }
    };
    void getUser();
  }, [providedCurrentUserId]);

  useEffect(() => {
    allUsersRef.current = allUsers;

    if (allUsers.length === 0) return;

    const usersById = new Map(allUsers.map(u => [u.user_id, u]));
    const resolveName = (id: string) => {
      const user = usersById.get(id);
      return user?.full_name?.trim() || user?.username?.trim() || 'کاربر نامشخص';
    };

    setSelectedParticipants(prev => {
      const hasUnresolved = prev.some(p => p.name === 'در حال بارگذاری...' || p.name === 'کاربر نامشخص');
      if (!hasUnresolved) return prev;
      return prev.map(p => ({ ...p, name: resolveName(p.id) }));
    });
    setSelectedNotifyUsers(prev => {
      const hasUnresolved = prev.some(p => p.name === 'در حال بارگذاری...' || p.name === 'کاربر نامشخص');
      if (!hasUnresolved) return prev;
      return prev.map(p => ({ ...p, name: resolveName(p.id) }));
    });
  }, [allUsers]);

  const requestDateInitializedRef =
    useRef(false);

  useEffect(() => {
    if (requestDateInitializedRef.current) {
      return;
    }

    requestDateInitializedRef.current = true;

    if (!requestJalaaliDate) {
      const m = moment();
      setRequestJalaaliDate(`${m.jYear()}/${String(m.jMonth() + 1).padStart(2, '0')}/${String(m.jDate()).padStart(2, '0')}`);
    }
  }, [requestJalaaliDate]);

  useEffect(() => {
    if (prefillData) {
      setSubject(prefillData.subject || '');
      setLocation(prefillData.location || '');
      setRepresentative(prefillData.representative || '');
      setPhone(prefillData.phone || '');
      setNotes(prefillData.notes || '');
      setPriority(prefillData.priority || 'medium');
      setStartTime(prefillData.startTime || '');
      setEndTime(prefillData.endTime || '');
      if (prefillData.requestJalaaliDate) {
        setRequestJalaaliDate(prefillData.requestJalaaliDate);
      }
      if (prefillData.dateJy && prefillData.dateJm && prefillData.dateJd) {
        setScheduleDate({ jy: prefillData.dateJy, jm: prefillData.dateJm, jd: prefillData.dateJd });
      }
      if (prefillData.meetingId) { setPrefillMeetingId(prefillData.meetingId); }
      // Only treat as calendar scheduling when a specific date was passed (drag from calendar cell)
      if (prefillData.dateJy && prefillData.dateJm && prefillData.dateJd) { setIsSchedulingFromCalendar(true); }
      if (prefillData.startTime && prefillData.endTime) {
        const [sh, sm] = prefillData.startTime.split(':').map(Number);
        const [eh, em] = prefillData.endTime.split(':').map(Number);
        const diffMin = (eh * 60 + em) - (sh * 60 + sm);
        if (diffMin <= 30) setRequestDuration('30 دقیقه');
        else if (diffMin <= 45) setRequestDuration('45 دقیقه');
        else if (diffMin <= 60) setRequestDuration('1 ساعت');
        else if (diffMin <= 90) setRequestDuration('1.5 ساعت');
        else if (diffMin <= 120) setRequestDuration('2 ساعت');
        else if (diffMin <= 180) setRequestDuration('3 ساعت');
        else if (diffMin <= 360) setRequestDuration('نیم روز');
        else setRequestDuration('یک روز');
      }
      const resolvePrefillUsersByIds = (
        ids: string[]
      ): Array<{ id: string; name: string }> =>
        ids.map((id) => {
          const user = allUsersRef.current.find(
            (u) => u.user_id === id);
          return {
            id,
            name:
              user?.full_name?.trim() ||
              user?.username?.trim() ||
              (allUsersRef.current.length === 0 ? 'در حال بارگذاری...' : 'کاربر نامشخص'),
          };
        });

      // Load participants from prefill IDs (name resolution via useOrgUsers data)
      if (prefillData.participantUserIds && prefillData.participantUserIds.length > 0) {
        setSelectedParticipants(resolvePrefillUsersByIds(prefillData.participantUserIds));
      }
      // Load all recipient roles even when participant IDs were supplied by the caller.
      if (prefillData.meetingId) {
        (async () => {
          try {
            const peoplePrefill = await fetchMeetingPeoplePrefill(prefillData.meetingId);
            if (!prefillData.participantUserIds?.length && peoplePrefill?.participantUserIds?.length) {
              setSelectedParticipants(resolvePrefillUsersByIds(peoplePrefill.participantUserIds));
            }
            if (peoplePrefill?.notifyUserIds?.length) {
              setSelectedNotifyUsers(resolvePrefillUsersByIds(peoplePrefill.notifyUserIds));
            }
            if (peoplePrefill?.externalParticipants?.length) {
              setSelectedExternal(peoplePrefill.externalParticipants);
            }
            setSelectedExternalInformees(peoplePrefill?.externalInformees ?? []);
          } catch {
            return;
          }
        })();
      }
      // Load agenda items when editing an existing meeting
      if (prefillData.meetingId) {
        (async () => {
          const items = await fetchMeetingAgendaItems(prefillData.meetingId!);
          if (items.length > 0) {
            setAgendaEnabled(true);
            setAgendaItems(items);
          }
        })();
      }
    }
  }, [prefillData]);

  const handleSignUp = async (e: React.FormEvent) => {
    e.preventDefault();
    toast.info('برای ایجاد حساب کاربری به صفحه ورود مراجعه کنید');
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault(); setLoading(true);
    try {
      const signedInUserId =
        await signInWithPassword({
          email: authForm.email,
          password: authForm.password,
        });
      if (signedInUserId) { setUserId(signedInUserId); setShowAuthError(false); toast.success('وارد شدید'); }
    } catch (error: unknown) {
      const message = getErrorMessage(error);
      toast.error(message === 'Invalid login credentials' ? 'ایمیل یا رمز اشتباه' : 'خطا در ورود');
    }
    finally { setLoading(false); }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userId) { toast.error('لطفا وارد شوید'); return; }
    if (!subject.trim()) { toast.error('موضوع جلسه را وارد کنید'); return; }

    setLoading(true);
    try {
      let gregDate: string;
      if (isSchedulingFromCalendar && scheduleDate) {
        const m = moment(`${scheduleDate.jy}/${scheduleDate.jm}/${scheduleDate.jd}`, 'jYYYY/jM/jD');
        gregDate = m.toDate().toISOString();
      } else if (requestJalaaliDate) {
        const m = moment(requestJalaaliDate, 'jYYYY/jMM/jDD');
        if (!m.isValid()) { toast.error('تاریخ شمسی نامعتبر'); setLoading(false); return; }
        gregDate = m.toDate().toISOString();
      } else { toast.error('تاریخ درخواست را وارد کنید'); setLoading(false); return; }

      const meetingRecord = buildMeetingPersistenceRecord({
        subject,

        gregorianRequestDate: gregDate,
        requestJalaaliDate,
        requestDuration,

        location,
        representative,
        phone,
        notes,

        priority,
        statusType,
        userId,

        notifyUserIds:
          selectedNotifyUsers.map(
            (user) => user.id
          ),

        participantUserIds:
          selectedParticipants.map(
            (participant) => participant.id
          ),

        externalParticipants:
          selectedExternal,
        externalInformees: selectedExternalInformees,

        repeatEnabled,
        repeatType,
        repeatInterval,
        repeatEndDate,
        repeatWeekday,

        reminderMinutes,
        meetingManager,
        calendarId: selectedCalendarId,

        isSchedulingFromCalendar,
        startTime,
        endTime,
      });

      if (prefillMeetingId) {
        await updatePrimaryMeeting(prefillMeetingId, meetingRecord);

        if (agendaEnabled) {
          await replaceMeetingAgendaItems(prefillMeetingId, agendaItems);
        }

        logAudit({ module: 'meetings', action: 'meeting_updated', entity_name: subject, entity_id: prefillMeetingId, details: `جلسه "${subject}" ویرایش شد`, severity: 'info' });

        toast.success('جلسه ویرایش شد');
      } else {
        let meetingData: { id: string } | null;
        if (repeatEnabled) {
          if (!repeatEndDate) throw new Error('پایان بازه تکرار را مشخص کنید');
          const records = buildRecurringMeetingRecords({ baseRecord: meetingRecord, repeatType, repeatInterval, repeatEndDate, repeatWeekday, repeatMonthlyMode, repeatMonthlyWeekday });
          const ids = await createMeetingSeries(seriesOperationRef.current, [meetingRecord, ...records], agendaEnabled ? agendaItems : [], repeatType === 'weekly' ? `هر ${repeatInterval} هفته` : `هر ${repeatInterval} ماه`);
          meetingData = { id: ids[0] };
        } else {
          meetingData = await createPrimaryMeeting(meetingRecord);

          if (selectedParticipants.length > 0 && meetingData) {
            await insertMeetingParticipantSnapshots(
              meetingData.id,
              selectedParticipants
            );
          }

          if (agendaEnabled && agendaItems.length > 0 && meetingData) {
            await insertMeetingAgendaItems(meetingData.id, agendaItems);
          }

        }
        logAudit({ module: 'meetings', action: 'meeting_created', entity_name: subject, entity_id: meetingData?.id, details: `جلسه جدید "${subject}" ثبت شد`, severity: 'info' });

        toast.success('درخواست جلسه ثبت شد');
      }

      // Save contact only when manually entered (not from contacts list)
      if (saveContact && !repFromContacts && representative.trim() && userId) {
        await saveRepresentativeMeetingContact({ userId, name: representative, phone, email: '' });
      }

      draft.clear();
      resetForm();
      onSuccess(subject, !!prefillMeetingId);
    } catch (error: unknown) {
      const message = getErrorMessage(error);
      console.error('Error:', error);
      toast.error(message || 'خطا در ثبت جلسه');
    }
    finally { setLoading(false); }
  };

  useLiveData(LIVE_DATA.contacts, async () => { if (userId) { const next = await fetchMeetingContacts(userId); setContacts(next); setAllContacts(next); } }, !!userId, undefined, userId || '');

  const resetForm = () => {
    seriesOperationRef.current = crypto.randomUUID();
    setSubject(''); setRequestDuration('1 ساعت'); setLocation(''); setRepresentative('');
    setPhone(''); setNotes(''); setPriority('medium'); setStatusType('requested'); setSaveContact(false);
    setRepFromContacts(false);
    setSelectedParticipants([]); setSelectedNotifyUsers([]); setSelectedExternal([]);
    setSelectedExternalInformees([]); setExternalInformeeSearch(''); setShowExternalInformeeDropdown(false);
    setRepeatEnabled(false); setRepeatType('weekly'); setRepeatInterval(1); setRepeatEndDate('');
    setRepeatWeekday(0); setRepeatMonthlyMode('specific'); setRepeatMonthlyWeekday(0);
    setReminderMinutes(15); setMeetingManager('');
    setStartTime(''); setEndTime(''); setScheduleDate(null);
    setIsSchedulingFromCalendar(false); setPrefillMeetingId(null);
    setSelectedCalendarId('');
    const m = moment();
    setRequestJalaaliDate(`${m.jYear()}/${String(m.jMonth() + 1).padStart(2, '0')}/${String(m.jDate()).padStart(2, '0')}`);
  };

  const addQuickExternal = async () => {
    if (!newExternalName.trim() || !userId) return;
    try {
      const data = await createExternalMeetingContact({ userId, name: newExternalName.trim(), phone: newExternalPhone.trim() || null, company: newExternalCompany.trim() || null, position: newExternalPosition.trim() || null });
      setContacts(prev => [...prev, data]); setSelectedExternal(prev => [...prev, newExternalName]);
      setNewExternalName(''); setNewExternalPhone(''); setNewExternalCompany(''); setNewExternalPosition(''); setShowAddExternal(false);
      toast.success('مخاطب اضافه شد');
    } catch { toast.error('خطا در افزودن مخاطب'); }
  };


  if (showAuthError) {
    return (
      <MeetingFormAuthFallback
        isSignUp={isSignUp}
        email={authForm.email}
        password={authForm.password}
        loading={loading}
        onSubmit={isSignUp ? handleSignUp : handleLogin}
        onEmailChange={(value) =>
          setAuthForm({ ...authForm, email: value })
        }
        onPasswordChange={(value) =>
          setAuthForm({ ...authForm, password: value })
        }
        onToggleMode={() => setIsSignUp(!isSignUp)}
      />
    );
  }

  return (
    <form onSubmit={handleSubmit} onChangeCapture={draft.mark} className="bg-white dark:bg-gray-800 rounded-lg shadow-md p-6">
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-xl font-bold dark:text-white">
          {prefillMeetingId ? 'ویرایش جلسه' : isSchedulingFromCalendar ? 'تنظیم جلسه' : 'درخواست جلسه جدید'}
        </h2>
        {onCancel && (
          <button type="button" onClick={() => { if (canCancel()) onCancel(); }} className="p-1.5 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors">
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        <MeetingCoreFields
          subject={subject}
          onSubjectChange={setSubject}

          calendars={calendars}
          selectedCalendarId={selectedCalendarId}
          onSelectedCalendarIdChange={setSelectedCalendarId}

          prefillMeetingId={prefillMeetingId}
          isSchedulingFromCalendar={isSchedulingFromCalendar}
          scheduleDate={scheduleDate}

          startTime={startTime}
          onStartTimeChange={setStartTime}
          endTime={endTime}
          onEndTimeChange={setEndTime}

          requestJalaaliDate={requestJalaaliDate}
          onRequestJalaaliDateChange={value => { draft.mark(); setRequestJalaaliDate(value); }}

          requestDuration={requestDuration}
          onRequestDurationChange={setRequestDuration}

          location={location}
          onLocationChange={setLocation}
        />

        <RepresentativeContactField
          representative={representative}
          phone={phone}
          contacts={allContacts}
          onRepresentativeChange={(value) => {
            setRepresentative(value);
            setRepFromContacts(false);
          }}
          onPhoneChange={(value) => {
            setPhone(value);
            setRepFromContacts(false);
          }}
          onSelectContact={(contact) => {
            setRepresentative(contact.name);
            setPhone(contact.phone ?? '');
            setRepFromContacts(true);
          }}
        />

        <MeetingMetadataFields
          priority={priority}
          statusType={statusType}
          notes={notes}
          onPriorityChange={setPriority}
          onStatusTypeChange={setStatusType}
          onNotesChange={setNotes}
        />
      </div>

      {/* Participants & Notify Users */}
      <MeetingPeopleFields
        groups={systemUserGroups}
        participants={selectedParticipants}
        notifyUsers={selectedNotifyUsers}
        onParticipantsChange={value => { draft.mark(); setSelectedParticipants(value); }}
        onNotifyUsersChange={value => { draft.mark(); setSelectedNotifyUsers(value); }}
      />

      {/* External Participants */}
      <ExternalParticipantsField
        contacts={contacts}
        selectedNames={selectedExternal}
        draft={{
          name: newExternalName,
          phone: newExternalPhone,
          company: newExternalCompany,
          position: newExternalPosition,
        }}
        isAddFormOpen={showAddExternal}
        onSelect={(name) =>
          setSelectedExternal((current) => [...current, name])
        }
        onRemove={(name) =>
          setSelectedExternal((current) =>
            current.filter((item) => item !== name)
          )
        }
        onDraftChange={(draft) => {
          setNewExternalName(draft.name);
          setNewExternalPhone(draft.phone);
          setNewExternalCompany(draft.company);
          setNewExternalPosition(draft.position);
        }}
        onAddFormOpenChange={setShowAddExternal}
        onAddContact={addQuickExternal}
      />

      <div className="mt-5">
        <ExternalInformeesSection
          searchRef={externalInformeeSearchRef}
          selected={selectedExternalInformees}
          setSelected={value => { draft.mark(); setSelectedExternalInformees(value); }}
          search={externalInformeeSearch}
          setSearch={setExternalInformeeSearch}
          showDropdown={showExternalInformeeDropdown}
          setShowDropdown={setShowExternalInformeeDropdown}
          options={contacts
            .map(contact => ({
              id: contact.id,
              name: contact.name,
              sub: [contact.position, contact.company, contact.phone].filter(Boolean).join(' · '),
            }))
            .filter(contact => !selectedExternalInformees.includes(contact.name)
              && `${contact.name} ${contact.sub}`.toLowerCase().includes(externalInformeeSearch.toLowerCase()))}
        />
      </div>

      {/* Meeting Manager */}
      <MeetingManagerField
        participants={selectedParticipants}
        managerId={meetingManager}
        onManagerChange={setMeetingManager}
      />

      {/* Repeat */}
      <RecurrenceFields
        enabled={repeatEnabled}
        type={repeatType}
        interval={repeatInterval}
        endDate={repeatEndDate}
        weekday={repeatWeekday}
        monthlyMode={repeatMonthlyMode}
        monthlyWeekday={repeatMonthlyWeekday}
        onEnabledChange={setRepeatEnabled}
        onTypeChange={setRepeatType}
        onIntervalChange={setRepeatInterval}
        onEndDateChange={setRepeatEndDate}
        onWeekdayChange={setRepeatWeekday}
        onMonthlyModeChange={setRepeatMonthlyMode}
        onMonthlyWeekdayChange={setRepeatMonthlyWeekday}
      />

      {/* Reminder */}
      <MeetingReminderField
        minutes={reminderMinutes}
        onMinutesChange={setReminderMinutes}
      />

      {/* Agenda */}
      <AgendaEditor
        enabled={agendaEnabled}
        items={agendaItems}
        participantNames={selectedParticipants.map(p => p.name)}
        externalNames={selectedExternal}
        onEnabledChange={setAgendaEnabled}
        onItemsChange={value => { draft.mark(); setAgendaItems(value); }}
        onValidationError={(message) => toast.error(message)}
      />

      <MeetingFormActions
        showSaveContact={!repFromContacts && representative.trim() !== ''}
        saveContact={saveContact}
        loading={loading}
        submitLabel={prefillMeetingId ? 'ذخیره تغییرات' : isSchedulingFromCalendar ? 'برنامه‌ریزی و ثبت نهایی' : 'ثبت درخواست جلسه'}
        onSaveContactChange={setSaveContact}
      >
        {onCancel && (
          <button type="button" onClick={() => { if (canCancel()) onCancel(); }}
            className="px-5 py-2.5 bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-600 font-medium transition-colors">
            انصراف
          </button>
        )}
      </MeetingFormActions>
    </form>
  );
}
