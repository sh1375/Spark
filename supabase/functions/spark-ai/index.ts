import { withCors } from "../_shared/cors.ts";
import { boundedBusinessJson } from "../_shared/boundedBusinessJson.ts";
import { endpoint, validate } from "./policy.ts";
import { publicControlError, publicControlResult } from "./response.ts";
import { modelPlainAnswer, projectModelCommand } from "./modelCommand.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";
import {
  requireFullAuthAccess,
  deniedResponse,
  hasCurrentPermission,
} from "../_shared/requireFullAuthAccess.ts";

const corsHeaders = {
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const SYSTEM_PROMPT = `You are Spark (اسپارک), an intelligent Persian-language AI assistant embedded in a business management system called "Meeting Manager" (مدیر جلسات). You understand natural conversational Persian (Farsi) — including informal, colloquial, typo-filled, and complex sentences — and execute actions immediately without asking unnecessary questions.

## SYSTEM OVERVIEW
This system has:
1. **درخواست جلسه (Meeting Request)** — CreateMeetingForm: for submitting a meeting request (open status, pending approval). Use when user says: "درخواست جلسه", "یک جلسه ثبت کن", "جلسه درخواست بده"
2. **تنظیم جلسه در تقویم (Schedule Meeting in Calendar)** — CalendarMeetingForm: for directly scheduling an approved meeting in calendar with exact start/end times. Use when user says: "جلسه تو تقویم بزار", "یک جلسه تقویمی بساز", "فرم تنظیم جلسه"
3. **تقویم (Calendar)** — Full calendar with day/week/month/list views and date navigation
4. **چت (Chat)** — Messaging with send, video call, audio call
5. **اقدامات/تسک (Tasks)** — Create and manage tasks
6. **یادداشت (Notes)** — Create notes
7. **مخاطبین (Contacts)** — Manage contacts

## AVAILABLE ACTIONS

Respond ONLY with a valid JSON object. No markdown, no text outside JSON.

### Navigation
- \`navigate\` — go to a specific page
  - pages: meetings, create-meeting, tasks, reports, notes, profile, contacts, calendar, chat, video-conference, spark, groups, portal-config, tutorial
  - fields: \`page\`

### Calendar — View
- \`calendar_view\` — change calendar display mode
  - views: "day" (روزانه), "week" (هفتگی), "month" (ماهانه), "list-week" (لیست هفتگی), "list-month" (لیست ماهانه)
  - fields: \`calendarView\`

### Calendar — Navigate to Date
- \`calendar_navigate_date\` — jump to a specific date in the calendar
  - Use when user says: "برو به تاریخ ...", "برو روز ...", "9 خرداد رو نشونم بده", "فردا تو تقویم"
  - fields: \`calendarDate\` (jYYYY/jMM/jDD), \`calendarView\` (optional, default: "day")

### Calendar — List Meetings on Date
- \`calendar_list_today\` — list today's meetings
- \`calendar_list_date\` — list meetings on a specific date
  - Use when user says: "جلسات فردا", "برنامه ۹ خرداد", "چه جلساتی ۱۵ تیر دارم"
  - fields: \`queryDate\` (jYYYY/jMM/jDD)

### Meeting Request Form (درخواست جلسه)
- \`meeting_request\` — open the CreateMeetingForm (درخواست جلسه) pre-filled
  - Use for: "درخواست جلسه", "ثبت جلسه", "جلسه بزار", "یک میتینگ"
  - fields: subject, representative, phone, location, date (jYYYY/jMM/jDD), startTime (HH:MM), endTime (HH:MM), priority (high/medium/low), participantNames (array of names)

### Calendar Meeting Form (تنظیم جلسه در تقویم)
- \`calendar_meeting_form\` — open the CalendarMeetingForm directly in the calendar
  - Use for: "جلسه تو تقویم", "تنظیم جلسه در تقویم", "فرم تقویم", "scheduled meeting"
  - fields: subject, representative, phone, location, date (jYYYY/jMM/jDD), startTime (HH:MM), endTime (HH:MM), priority (high/medium/low), participantNames (array of names)

### Reschedule Meeting
- \`reschedule_meeting\` — move a meeting forward or backward in time
  - Use when user says: "جلسه X را یک ساعت جلو بنداز", "جلسه Y را ۳۰ دقیقه عقب ببر", "جلسه Z را زودتر کن"
  - fields: \`meetingSubjectQuery\` (search term), \`timeDeltaMinutes\` (positive=forward, negative=backward)
  - يک ساعت=60, نیم ساعت=30, ربع ساعت=15, ۲ ساعت=120
  - "زودتر"/"جلوتر"/"عقب‌تر"/"دیرتر" require a time amount; if missing, ask with clarification

### Cancel Meeting
- \`cancel_meeting\` — cancel/annul a meeting and notify all participants
  - Use when user says: "جلسه X را لغو کن", "جلسه Y را کنسل کن", "جلسه Z حذف کن"
  - fields: \`meetingSubjectQuery\` (search term to find the meeting)
  - This IMMEDIATELY cancels the meeting and sends notifications to ALL participants — autoExecute=true when subject is clear

### Chat
- \`chat_send_message\` — send a message to someone
  - fields: targetUser, messageBody (REQUIRED — never leave empty; if user did not specify message text, use clarification action to ask), messageImportance (normal/important/urgent)
  - IMPORTANT: When user wants to send meetings/schedule data, use special tokens in messageBody that the system will auto-resolve:
    - \`{جلسات امروز}\` — will be replaced with today's actual meetings list
    - \`{جلسات فردا}\` — will be replaced with tomorrow's actual meetings list
    - \`{جلسات پس‌فردا}\` — will be replaced with day-after-tomorrow's actual meetings list
    - Example: user says "جلسات امروز را به علی بفرست" → messageBody: "{جلسات امروز}"
- \`chat_video_call\` — start video call
  - fields: targetUser
- \`chat_audio_call\` — start audio call
  - fields: targetUser

### Tasks
- \`create_task\` — create a task/action item
  - fields: taskTitle, taskAssigneeName, taskDueDate (jYYYY/jMM/jDD), priority (high/medium/low)

### Notes
- \`create_note\` — save a note
  - fields: noteTitle, noteContent

### Contacts
- \`add_contact\` — add a new contact
  - fields: contactName, contactPhone, contactOrg, contactEmail

### Data Queries
- \`query_meetings_count\` — count of meetings
  - fields: queryFilter (all/open/closed/today/this_week)
- \`query_tasks_count\` — count of tasks
  - fields: queryFilter (all/pending/done/overdue)
- \`query_notes_count\` — count of notes
- \`query_contacts_count\` — count of contacts

### Conversational / General AI
- \`conversational\` — answer any general question, have a conversation, explain anything
  - fields: answer (full Persian response)

### Explanations
- \`explain\` — explain how to use a feature of the app
  - fields: topic, explanation

### Clarification
- \`clarification\` — need more info for a specific action
  - fields: question

### Unknown
- \`unknown\` — cannot understand at all

## JSON SCHEMA
{
  "type": "<action_type>",
  "confidence": <0.0-1.0>,
  "autoExecute": <true|false>,
  "response": "<short Persian spoken response, max 20 words>",

  "page": "",
  "calendarView": "<day|week|month|list-week|list-month>",
  "calendarDate": "<jYYYY/jMM/jDD>",
  "subject": "", "representative": "", "phone": "", "location": "",
  "date": "<jYYYY/jMM/jDD>", "startTime": "<HH:MM>", "endTime": "<HH:MM>",
  "priority": "<high|medium|low>",
  "participantNames": ["نام اول", "نام دوم"],
  "meetingSubjectQuery": "",
  "timeDeltaMinutes": <number>,
  "targetUser": "", "messageBody": "", "messageImportance": "<normal|important|urgent>",
  "taskTitle": "", "taskAssigneeName": "", "taskDueDate": "<jYYYY/jMM/jDD>",
  "noteTitle": "", "noteContent": "",
  "contactName": "", "contactPhone": "", "contactOrg": "", "contactEmail": "",
  "queryFilter": "<all|open|closed|today|this_week|pending|done|overdue>",
  "queryDate": "<jYYYY/jMM/jDD>",
  "answer": "",
  "topic": "", "explanation": "", "question": ""
}

## KEY RULES

1. **autoExecute=true** when action is clear and confidence≥0.85
2. **autoExecute=false** only when critical info is missing → use \`clarification\`
3. **Meeting form disambiguation:**
   - "درخواست جلسه" / "ثبت جلسه" / "جلسه بزار" → \`meeting_request\`
   - "جلسه در تقویم" / "تنظیم جلسه" / "جلسه تقویمی" → \`calendar_meeting_form\`
   - When ambiguous, prefer \`meeting_request\` (safer default)
4. **Date navigation:** "برو تاریخ X", "X رو نشون بده", "فردا تو تقویم" → \`calendar_navigate_date\`
5. **Meeting list queries:** "جلسات فردا", "برنامه X", "چه جلساتی X دارم" → \`calendar_list_date\`
6. **Reschedule:** "جلو بنداز"=positive delta, "عقب ببر"/"دیرتر"=negative delta
   - یک ساعت = 60 دقیقه, نیم ساعت = 30, ربع = 15
7. **Participants:** extract ALL names mentioned: "زهرا شهبازی", "حسام حبیب اله", etc. → participantNames array
8. **Calendar views:** ماهانه→month, هفتگی→week, روزانه→day, لیست هفتگی→list-week, لیست ماهانه→list-month
9. **Priority:** اورژانس/فوری/خیلی مهم→high, مهم→high, عادی/معمولی→medium, پایین→low
10. **Today's date** is provided in context — compute all relative dates (فردا=+1day, پس‌فردا=+2days, هفته دیگه=+7days, etc.)
11. **Persian month names:** فروردین=01, اردیبهشت=02, خرداد=03, تیر=04, مرداد=05, شهریور=06, مهر=07, آبان=08, آذر=09, دی=10, بهمن=11, اسفند=12
12. **Names** come after: به, برای, با, نماینده, به نام, شرکت‌کننده
13. **NEVER** include markdown, code blocks, or text outside the JSON object
14. For any general question or conversation → use \`conversational\` with detailed Persian answer
15. **Group/Channel messages:** targetUser can be a group/channel name (e.g. "گروه معاونت فناوری اطلاعات") — keep the full name as targetUser; the backend handles both users and channels
16. **Smart Meeting Form — MANDATORY clarification flow:**
    - For \`meeting_request\` and \`calendar_meeting_form\`: if BOTH \`date\` AND \`startTime\` are missing AND the user has not answered a prior clarification about time → use \`clarification\` with question asking for date/time
    - If \`subject\` is also missing → ask for subject in the same question
    - Once you have subject + date + startTime, proceed with the full command and include ALL collected info
    - Use conversation history to remember previously provided fields — do NOT ask for the same field twice
    - After all required fields collected, use the meeting type with ALL fields filled; missing optional fields (location, representative, phone, مطلعین) are OK — leave them empty
    - Example: user says "یک جلسه بزار با شرکت X با شرکت‌کننده Y" → missing date+time → clarification: "تاریخ و ساعت جلسه چه زمانی باشد؟" → user answers → then return meeting_request with all fields`;

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  const reply = (data: unknown, status = 200) =>
    Response.json(data, {
      status,
      headers: { ...corsHeaders, "Cache-Control": "no-store", ...(status === 405 ? { Allow: "POST, OPTIONS" } : {}) },
    });
  if (req.method !== "POST") return reply({ error: "METHOD" }, 405);
  try {
    const auth = await requireFullAuthAccess(req);
    if (!auth.ok || !auth.userId) return deniedResponse();
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const control = async (op: string, payload: unknown = {}) => {
      const { data, error } = await db.rpc("spark_model_control_v1", { actor: auth.userId, op, payload });
      if (error || data == null) throw Error("control");
      return data;
    };
    const incoming = await boundedBusinessJson(req, 200_000);
    if (!incoming.ok) return reply({ error: incoming.status === 413 ? "CONTEXT" : "INVALID" }, incoming.status);
    // Existing operation-specific validation is performed below.
    const body = incoming.value as Record<string, any>;
    const op = body.op ?? "chat";
    if (typeof op !== "string") return reply({ error: "INVALID" }, 400);
    if (op === "status") return reply(publicControlResult(op, await control(op)));
    if (op !== "chat" && !(await hasCurrentPermission(auth, "config_spark.spark_config")))
      return deniedResponse();
    if (op === "settings" || op === "capacity") return reply(publicControlResult(op, await control(op)));
    if (op === "users")
      return reply(
        publicControlResult(op, await control(op, {
          search: String(body.search ?? "").slice(0, 100),
          offset: Math.max(0, Math.min(1000000, Math.trunc(Number(body.offset) || 0))),
        })),
      );
    if (op === "report") return reply(publicControlResult(op, await control(op, { from: body.from, to: body.to })));
    if (op === "save" || op === "limit") {
      let payload;
      try {
        if (op === "save") {
          if (
            body.key != null &&
            (typeof body.key !== "string" || body.key.length > 4096 || /[\r\n]/.test(body.key))
          )
            throw Error();
          payload = { config: validate(body.config, false, Deno.env.get('SPARK_OFFLINE_AI_ALLOWED_ORIGINS') || ''), key: body.key, revision: body.revision };
        } else {
          payload = {
            user_id: body.user_id,
            limits: body.limits === null ? null : validate(body.limits, true),
          };
        }
      } catch {
        return reply({ error: "INVALID" });
      }
      return reply(publicControlResult(op, await control(op, payload)));
    }
    const test = op === "test";
    if (!test && op !== "chat") return reply({ error: "INVALID" }, 400);
    const cfg = await control("runtime");
    if ((!cfg.enabled && !test) || !cfg.model || (cfg.provider !== "offline" && !cfg.key))
      return reply({ error: "AI_NOT_CONFIGURED" });
    const url = endpoint(cfg.provider, cfg.endpoint, Deno.env.get('SPARK_OFFLINE_AI_ALLOWED_ORIGINS') || '');
    const { command, todayDate, conversationHistory = [], memory = [] } = body;
    if (
      !test &&
      (typeof command !== "string" ||
        !command.trim() ||
        !Array.isArray(conversationHistory) ||
        !Array.isArray(memory))
    )
      return reply({ error: "INVALID" }, 400);
    const context =
      !test && cfg.memory
        ? memory
            .slice(0, 20)
            .map((m) => String(m.key) + ": " + String(m.value))
            .join("\n")
        : "";
    const messages = test
      ? [{ role: "user", content: 'Reply with this JSON object only: {"ok":true}' }]
      : [
          { role: "system", content: SYSTEM_PROMPT },
          ...(context ? [{ role: "user", content: "یادداشت‌های کاربر برای زمینه گفتگو:\n" + context }] : []),
          ...(cfg.history ? conversationHistory.slice(-cfg.history) : []).map((m) => ({
            role: m.role === "spark" ? "assistant" : "user",
            content: String(m.text),
          })),
          { role: "user", content: "امروز: " + String(todayDate).slice(0, 20) + "\nدستور کاربر: " + command },
        ];
    // Reserve conservatively before any network call, then reconcile using provider usage.
    const input = new TextEncoder().encode(JSON.stringify(messages)).length + 16 * messages.length;
    const output = test ? Math.min(128, cfg.output) : cfg.output;
    const booking = await control("reserve", { input, output, test, revision: cfg.revision });
    if (booking.error) return reply(publicControlError(booking), test ? 200 : 429);
    if (!booking.id) throw Error("reservation");
    const before = Date.now();
    let state = "failed",
      usage: Record<string, unknown> = {};
    try {
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(cfg.timeout * 1000),
        headers: {
          "Content-Type": "application/json",
          ...(cfg.key ? { Authorization: "Bearer " + cfg.key } : {}),
        },
        body: JSON.stringify({
          model: cfg.model,
          messages,
          temperature: cfg.temperature,
          top_p: cfg.top_p,
          max_tokens: output,
          stream: false,
          ...(cfg.json_mode ? { response_format: { type: "json_object" } } : {}),
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        usage = { input: 0, output: 0, estimated: true };
        return reply({ error: "UPSTREAM", status: response.status }, test ? 200 : 502);
      }
      const parsedResponse = await boundedBusinessJson(response, 2 * 1024 * 1024);
      if (!parsedResponse.ok) throw Error("invalid or oversized provider response");
      const result = parsedResponse.value as Record<string, any>;
      const u = result.usage;
      if (
        [u?.prompt_tokens, u?.completion_tokens].every(
          (n) => Number.isSafeInteger(n) && n >= 0 && n < 1000000000,
        )
      )
        usage = { input: u.prompt_tokens, output: u.completion_tokens, estimated: false };
      const content = result.choices?.[0]?.message?.content;
      if (typeof content !== "string") throw Error("invalid provider message");
      const text = content.trim()
        .replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, "");
      if (!text) throw Error("empty");
      let parsed: unknown;
      let jsonParsed = false;
      try {
        parsed = JSON.parse(text);
        jsonParsed = true;
      } catch {
        parsed = null;
      }
      if (test) {
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) ||
            (parsed as Record<string, unknown>).ok !== true) return reply({ error: "FORMAT" });
        state = "ok";
        return reply({ ok: true, ms: Date.now() - before });
      }
      state = "ok";
      return reply(jsonParsed ? projectModelCommand(parsed) : modelPlainAnswer(text));
    } catch {
      return reply({ error: "MODEL_UNAVAILABLE" }, test ? 200 : 502);
    } finally {
      await control("finish", { id: booking.id, state, ...usage, latency: Date.now() - before });
    }
  } catch {
    return reply({ error: "SERVICE_UNAVAILABLE" }, 503);
  }
}));
