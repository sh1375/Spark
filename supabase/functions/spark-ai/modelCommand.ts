// Responses from an AI provider are untrusted command data, not a way to
// extend the application's action protocol. Only copy fields for the selected
// action. Authentication and resource authorization remain mandatory at execution.
const actionFields: Record<string, readonly string[]> = {
  navigate: ['page'],
  calendar_view: ['calendarView'],
  calendar_navigate_date: ['calendarDate', 'date', 'calendarView'],
  calendar_list_today: [],
  calendar_list_date: ['queryDate', 'date'],
  meeting_request: ['subject', 'representative', 'phone', 'location', 'date', 'startTime', 'endTime', 'priority', 'participantNames'],
  calendar_meeting_form: ['subject', 'representative', 'phone', 'location', 'date', 'startTime', 'endTime', 'priority', 'participantNames'],
  reschedule_meeting: ['meetingSubjectQuery', 'timeDeltaMinutes'],
  cancel_meeting: ['meetingSubjectQuery'],
  chat_send_message: ['targetUser', 'messageBody', 'messageImportance'],
  chat_video_call: ['targetUser'],
  chat_audio_call: ['targetUser'],
  create_task: ['taskTitle', 'taskAssigneeName', 'taskDueDate', 'priority'],
  create_note: ['noteTitle', 'noteContent'],
  add_contact: ['contactName', 'contactPhone', 'contactOrg', 'contactEmail'],
  query_meetings_count: ['queryFilter'],
  query_tasks_count: ['queryFilter'],
  query_notes_count: ['queryFilter'],
  query_contacts_count: ['queryFilter'],
  conversational: ['answer'],
  explain: ['topic', 'explanation'],
  clarification: ['question'],
  unknown: [],
};

const readActions = new Set([
  'navigate', 'calendar_view', 'calendar_navigate_date', 'calendar_list_today',
  'calendar_list_date', 'query_meetings_count', 'query_tasks_count',
  'query_notes_count', 'query_contacts_count', 'conversational', 'explain',
]);

const enumFields: Record<string, readonly string[]> = {
  page: ['meetings', 'create-meeting', 'tasks', 'reports', 'notes', 'profile', 'contacts', 'calendar', 'chat', 'video-conference', 'spark', 'groups', 'portal-config', 'tutorial'],
  calendarView: ['day', 'week', 'month', 'list-week', 'list-month'],
  priority: ['high', 'medium', 'low'],
  messageImportance: ['normal', 'important', 'urgent'],
  queryFilter: ['all', 'open', 'closed', 'today', 'this_week', 'pending', 'done', 'overdue'],
};
const dateFields = new Set(['date', 'calendarDate', 'queryDate', 'taskDueDate']);
const timeFields = new Set(['startTime', 'endTime']);
const longFields = new Set(['answer', 'explanation', 'messageBody', 'noteContent']);
const textLimits: Record<string, number> = {
  answer: 65536, explanation: 65536, messageBody: 16384, noteContent: 16384,
  response: 4000, question: 4000, phone: 100, contactPhone: 100, contactEmail: 320,
};

function digitString(value: string) {
  return value.replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x0660));
}
function dateValue(value: string) {
  const match = /^([0-9]{4})\/([0-9]{1,2})\/([0-9]{1,2})$/.exec(digitString(value));
  if (!match) throw Error('date');
  const [, y, m, d] = match;
  const month = Number(m), day = Number(d);
  if (Number(y) < 1200 || Number(y) > 1600 || month < 1 || month > 12 ||
      day < 1 || day > (month <= 6 ? 31 : 30)) throw Error('date');
  return y + '/' + m.padStart(2, '0') + '/' + d.padStart(2, '0');
}

function fieldText(name: string, value: unknown) {
  if (typeof value !== 'string' || value.length > (textLimits[name] ?? 512)) throw Error('field');
  // Natural-language message bodies may be multiline, but identifiers must not
  // contain embedded control characters, NUL or directional override marks.
  const multiline = longFields.has(name) || name === 'response' || name === 'question';
  if ((multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/ : /[\x00-\x1f\x7f-\x9f]/).test(value) ||
      /[\u202a-\u202e\u2066-\u2069]/u.test(value)) throw Error('field');
  const text = value.trim();
  if (!text) return '';
  if (Object.hasOwn(enumFields, name) && !enumFields[name].includes(text)) throw Error('enum');
  if (dateFields.has(name)) return dateValue(text);
  if (timeFields.has(name)) {
    const clock = digitString(text);
    if (!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(clock)) throw Error('time');
    return clock;
  }
  return text;
}

function invalidCommand() {
  return {
    type: 'unknown', confidence: 0, autoExecute: false,
    response: 'پاسخ مدل ساختار معتبر ندارد. لطفاً دستور خود را دوباره بیان کنید.',
  };
}

export function projectModelCommand(value: unknown): Record<string, unknown> {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return invalidCommand();
    const raw = value as Record<string, unknown>;
    const type = raw.type;
    if (typeof type !== 'string' || !Object.hasOwn(actionFields, type)) return invalidCommand();
    if (typeof raw.confidence !== 'number' || !Number.isFinite(raw.confidence) ||
        raw.confidence < 0 || raw.confidence > 1) return invalidCommand();
    const result: Record<string, unknown> = {
      type, confidence: raw.confidence,
      autoExecute: readActions.has(type) && raw.autoExecute === true && raw.confidence >= 0.85,
    };
    if (raw.response != null) {
      const response = fieldText('response', raw.response);
      if (response) result.response = response;
    }
    for (const name of actionFields[type]) {
      const field = raw[name];
      // Models commonly emit empty irrelevant placeholders. Null/empty
      // optional fields are omitted, never coerced into executable data.
      if (field == null || field === '') continue;
      if (name === 'participantNames') {
        if (!Array.isArray(field) || field.length > 100) return invalidCommand();
        const names = field.map(item => fieldText('participantName', item));
        if (names.some(item => !item)) return invalidCommand();
        result[name] = [...new Set(names)];
      } else if (name === 'timeDeltaMinutes') {
        if (typeof field !== 'number' || !Number.isSafeInteger(field) ||
            field === 0 || Math.abs(field) >= 1440) return invalidCommand();
        result[name] = field;
      } else {
        const text = fieldText(name, field);
        if (text) result[name] = text;
      }
    }
    if ((type === 'navigate' && !result.page) ||
        (type === 'calendar_list_date' && !result.queryDate && !result.date) ||
        (type === 'calendar_navigate_date' && !result.calendarDate && !result.date) ||
        (type === 'cancel_meeting' && !result.meetingSubjectQuery) ||
        (type === 'reschedule_meeting' && (!result.meetingSubjectQuery || !result.timeDeltaMinutes)) ||
        (type === 'chat_send_message' && (!result.targetUser || !result.messageBody)) ||
        ((type === 'chat_video_call' || type === 'chat_audio_call') && !result.targetUser) ||
        (type === 'create_task' && !result.taskTitle) ||
        (type === 'create_note' && !result.noteTitle && !result.noteContent) ||
        (type === 'add_contact' && !result.contactName && !result.contactPhone)) return invalidCommand();
    return result;
  } catch {
    return invalidCommand();
  }
}

export function modelPlainAnswer(text: unknown): Record<string, unknown> {
  try {
    const answer = fieldText('answer', text);
    if (!answer) return invalidCommand();
    return { type: 'conversational', answer, response: answer, autoExecute: false, confidence: 1 };
  } catch {
    return invalidCommand();
  }
}
