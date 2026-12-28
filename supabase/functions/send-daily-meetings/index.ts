import { reportEdgeFailure } from "../_shared/edgeFailure.ts";
import { dailySmsDiagnostic, dailyProviderId, dailyProviderCost } from "./dailyReportPrivacy.ts";
import { baleBotApiUrl } from "../_shared/baleUrls.ts";
import { handleSendSms } from "../send-sms/handler.ts";
import { dispatchLocalSms } from "../_shared/localSms.ts";
import { withCors } from "../_shared/cors.ts";
import { boundedBusinessJson } from "../_shared/boundedBusinessJson.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { deniedResponse } from "../_shared/requireFullAuthAccess.ts";
import {
  corsHeaders,
  TEHRAN_TIMEZONE,
  getTehranDateParts,
  getTehranNow,
  JALAALI_WEEKDAYS,
  formatJalaaliDate,
  formatJalaaliShort,
  renderTemplate,
  validLocation,
  normalizePhone,
  DEFAULT_NOTIF_TITLE,
  DEFAULT_NOTIF_BODY,
  DEFAULT_SMS_LINE,
  DEFAULT_SMS_BODY,
  adminClient,
  SCHEDULE_GRACE_PERIOD_MINUTES,
  SEND_WINDOW_MINUTES,
  authorize,
  isWithinSendWindow,
  parseTimeToMinutes,
  resolveDailyReportRecipients,
} from "./dailyReportSupport.ts";

// ─── Main handler ────────────────────────────────────────────────────────────
Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }
  if (req.method !== "POST") return Response.json({ ok: false, error: "METHOD_NOT_ALLOWED" }, {
    status: 405, headers: { ...corsHeaders, "Allow": "POST, OPTIONS", "Cache-Control": "no-store" },
  });

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  // ── Auth ──
  // X-Cron-Secret header for VPS cron / systemd; Authorization Bearer for admin UI
  const cronSecretHeader = req.headers.get("x-cron-secret") || req.headers.get("X-Cron-Secret");
  const callerType = await authorize(req, cronSecretHeader);

  if (!callerType) return deniedResponse();

  try {
    // Invalid/missing JSON or truthy string flags must never initiate delivery.
    // The existing UI explicitly requests manual force and the scheduler
    // explicitly requests scheduled mode. A preview is non-mutating.
    const parsed = await boundedBusinessJson(req);
    if (!parsed.ok) return json({ ok: false, error: parsed.error }, parsed.status);
    const body = parsed.value;
    const allowedFlags = new Set(["force", "scheduled", "dry_run"]);
    if (Object.entries(body).some(([key, value]) => !allowedFlags.has(key) || typeof value !== "boolean")) {
      return json({ ok: false, error: "invalid_report_flags" }, 400);
    }
    const force = body.force === true;
    const dryRun = body.dry_run === true;
    const scheduled = body.scheduled === true;
    if ((scheduled && (force || callerType !== "cron")) || (!dryRun && !force && !scheduled)) {
      return json({ ok: false, error: "invalid_report_mode" }, 400);
    }
    const supabase = adminClient();

    // ── Load config ──
    const { data: config, error: cfgErr } = await supabase
      .from("daily_report_config")
      .select("id,is_enabled,send_time,send_days,send_empty_report,send_via_notification,send_via_sms,send_via_bale,notification_title_tpl,notification_body_tpl,sms_tpl,recipient_user_ids,recipient_group_ids")
      .maybeSingle();

    if (cfgErr) return json({ ok: false, reason: "config_unavailable", error: "DAILY_REPORT_CONFIG_FAILED", incidentId: reportEdgeFailure("send-daily-meetings", "CONFIG_FAILED") }, 503);
    if (!config) return json({ ok: false, reason: "no_config" });
    if (!config.is_enabled && !force) return json({ ok: false, reason: "disabled" });

    // ── Tehran time ──
    const tehranNow = getTehranNow();
    const tehranDateParts = getTehranDateParts();
    const tehranYear = parseInt(tehranDateParts.year);
    const tehranMonth = parseInt(tehranDateParts.month);
    const tehranDay = parseInt(tehranDateParts.day);

    // ── Scheduled check with grace period ──
    const currentMinutes = parseTimeToMinutes(tehranNow.time);
    const configuredMinutes = parseTimeToMinutes(config.send_time || "07:00");
    if (scheduled && (!Number.isFinite(configuredMinutes) ||
        (config.send_days != null && (!Array.isArray(config.send_days) ||
          config.send_days.some((day: unknown) => typeof day !== "number" || !Number.isInteger(day) || day < 0 || day > 6))))) {
      return json({ ok: false, error: "invalid_report_schedule" }, 409);
    }
    const withinSendWindow = isWithinSendWindow(currentMinutes, configuredMinutes, SEND_WINDOW_MINUTES);
    const withinGracePeriod =
      currentMinutes >= configuredMinutes &&
      currentMinutes < configuredMinutes + SCHEDULE_GRACE_PERIOD_MINUTES;
    const pastGracePeriod = currentMinutes >= configuredMinutes + SCHEDULE_GRACE_PERIOD_MINUTES;

    if (scheduled && !dryRun) {
      try {
        await supabase.from("daily_report_scheduler_heartbeat").upsert({
          singleton_id: 1,
          last_seen_at: new Date().toISOString(),
          last_tehran_date: tehranNow.date,
          last_tehran_time: tehranNow.time,
          configured_time: config.send_time,
          source: "systemd",
          updated_at: new Date().toISOString(),
        }, { onConflict: "singleton_id" });
      } catch { /* heartbeat must never block report delivery */ }
    }

    if (scheduled && !force) {
      const allowedDays: number[] = config.send_days ?? [0, 1, 2, 3, 4, 5, 6];
      if (!allowedDays.includes(tehranNow.weekdayIndex)) {
        return json({
          ok: false,
          trigger_type: "scheduled",
          timezone: TEHRAN_TIMEZONE,
          tehran_date: tehranNow.date,
          tehran_time: tehranNow.time,
          configured_time: config.send_time,
          within_send_window: withinSendWindow,
          within_grace_period: withinGracePeriod,
          already_processed: false,
          reason: "skipped_day",
          tehran_weekday: tehranNow.weekdayIndex,
        });
      }

      if (!withinGracePeriod) {
        if (pastGracePeriod) {
          // Beyond grace period — mark as missed, do not send
          if (!dryRun) {
            try {
              await supabase.from("daily_report_runs").insert({
                config_id: config.id,
                report_date: tehranNow.date,
                timezone: TEHRAN_TIMEZONE,
                scheduled_time: config.send_time,
                started_at: new Date().toISOString(),
                completed_at: new Date().toISOString(),
                status: "missed",
                trigger_type: "scheduled",
                run_key: `${config.id}:${tehranNow.date}:scheduled`,
                error_text: `past_grace_period: ${tehranNow.time} > ${config.send_time}+${SCHEDULE_GRACE_PERIOD_MINUTES}min`,
              });
            } catch { /* non-fatal */ }
          }
          return json({
            ok: false,
            trigger_type: "scheduled",
            timezone: TEHRAN_TIMEZONE,
            tehran_date: tehranNow.date,
            tehran_time: tehranNow.time,
            configured_time: config.send_time,
            within_send_window: withinSendWindow,
            within_grace_period: false,
            already_processed: false,
            reason: "missed",
          });
        }
        // Before send_time — not time yet
        return json({
          ok: false,
          trigger_type: "scheduled",
          timezone: TEHRAN_TIMEZONE,
          tehran_date: tehranNow.date,
          tehran_time: tehranNow.time,
          configured_time: config.send_time,
          within_send_window: false,
          within_grace_period: false,
          already_processed: false,
          reason: "skipped_not_time",
        });
      }
    }

    // ── Idempotency: check daily_report_runs ──
    const reportDate = tehranNow.date;
    const triggerType = force ? "manual" : "scheduled";
    const runKey = force
      ? `${config.id}:${reportDate}:manual:${crypto.randomUUID()}`
      : `${config.id}:${reportDate}:scheduled`;

    if (!dryRun) {
      // For scheduled: check if a scheduled run already exists for today
      if (!force) {
        const { data: existingScheduled } = await supabase
          .from("daily_report_runs")
          .select("id, status")
          .eq("config_id", config.id)
          .eq("report_date", reportDate)
          .eq("trigger_type", "scheduled")
          .maybeSingle();

        if (existingScheduled && (existingScheduled.status === "completed" || existingScheduled.status === "running")) {
          return json({
            ok: false,
            trigger_type: "scheduled",
            timezone: TEHRAN_TIMEZONE,
            tehran_date: tehranNow.date,
            tehran_time: tehranNow.time,
            configured_time: config.send_time,
            within_send_window: withinSendWindow,
            within_grace_period: withinGracePeriod,
            already_processed: true,
            reason: "already_processed",
            status: existingScheduled.status,
          });
        }
      }

      // Insert run record with unique run_key (atomic — concurrent requests get unique constraint violation)
      const { error: insertErr } = await supabase.from("daily_report_runs").insert({
        config_id: config.id,
        report_date: reportDate,
        timezone: TEHRAN_TIMEZONE,
        scheduled_time: config.send_time,
        started_at: new Date().toISOString(),
        status: "running",
        trigger_type: triggerType,
        run_key: runKey,
      });

      if (insertErr) {
        // Only a unique violation is an already-processed result. Other DB
        // failures are not mislabeled as a successful idempotency decision.
        if(insertErr.code !== "23505") return json({ok:false,reason:"run_insert_failed",error:"DAILY_REPORT_RUN_FAILED",incidentId:reportEdgeFailure("send-daily-meetings","RPC_FAILED")},503);
        return json({
          ok: false,
          trigger_type: triggerType,
          timezone: TEHRAN_TIMEZONE,
          tehran_date: tehranNow.date,
          tehran_time: tehranNow.time,
          configured_time: config.send_time,
          within_send_window: withinSendWindow,
          within_grace_period: withinGracePeriod,
          already_processed: true,
          reason: "already_processed",
          error: "ALREADY_PROCESSED",
        });
      }
    }

    // ── Resolve recipients ──
    const resolved = await resolveDailyReportRecipients(supabase, config);
    const recipientIds = resolved.recipientIds;

    if (recipientIds.length === 0) {
      // Update run record
      if (!dryRun) {
        await supabase.from("daily_report_runs")
          .update({ status: "skipped_no_recipients", completed_at: new Date().toISOString(), error_text: "no_recipients" })
          .eq("run_key", runKey);
      }
      return json({
        ok: false,
        trigger_type: triggerType,
        timezone: TEHRAN_TIMEZONE,
        tehran_date: tehranNow.date,
        tehran_time: tehranNow.time,
        configured_time: config.send_time,
        within_send_window: withinSendWindow,
        within_grace_period: withinGracePeriod,
        already_processed: false,
        reason: "skipped_no_recipients",
        recipient_count: 0,
        meeting_count: 0,
      });
    }

    // ── Fetch per-recipient calendar meetings ──
    // Uses the SAME visibility logic as CalendarPage.tsx:
    //   Creator      → always visible
    //   Participant  → visible unless meeting_inbox status is 'pending' or 'declined'
    //   Observer     → visible unless meeting_inbox status is 'pending' or 'declined'
    // This is the single source of truth for "what meetings show in a user's calendar".
    // The shared service lives at src/lib/getUserCalendarMeetings.ts.
    // This edge function inlines the same logic because Deno can't import from src/.

    const EXCLUDED_INBOX_STATUSES = new Set(["pending", "declined"]);

    // Batch fetch: 1 meetings query + 1 meeting_inbox query for all recipients
    const { data: allMeetings, error: meetingsErr } = await supabase
      .from("meetings")
      .select("id,subject,request_date,start_time,end_time,duration,location,representative,phone,notes,priority,status,status_type,created_at,user_id,calendar_id,external_participants,participant_user_ids,notify_users,members_only,meeting_manager,is_online")
      .neq("status", "closed")
      .eq("status_type", "scheduled")
      .eq("request_local_date", tehranNow.date)
      .order("start_time", { ascending: true, nullsFirst: false });

    if (meetingsErr) {
      const incidentId = reportEdgeFailure("send-daily-meetings", "RPC_FAILED");
      if (!dryRun) {
        await supabase.from("daily_report_runs")
          .update({ status: "failed", completed_at: new Date().toISOString(), error_text: "MEETINGS_QUERY_FAILED:" + incidentId })
          .eq("run_key", runKey);
      }
      return json({
        ok: false,
        trigger_type: triggerType,
        timezone: TEHRAN_TIMEZONE,
        tehran_date: tehranNow.date,
        tehran_time: tehranNow.time,
        reason: "meetings_query_error",
        error: "MEETINGS_QUERY_FAILED", incidentId,
      });
    }

    // Fetch meeting_inbox for all recipients
    const { data: allInbox, error: inboxErr } = await supabase
      .from("meeting_inbox")
      .select("meeting_id,user_id,status")
      .in("user_id", recipientIds);

    if (inboxErr) {
      const incidentId = reportEdgeFailure("send-daily-meetings", "RPC_FAILED");
      if (!dryRun) {
        await supabase.from("daily_report_runs")
          .update({ status: "failed", completed_at: new Date().toISOString(), error_text: "INBOX_QUERY_FAILED:" + incidentId })
          .eq("run_key", runKey);
      }
      return json({
        ok: false,
        trigger_type: triggerType,
        timezone: TEHRAN_TIMEZONE,
        tehran_date: tehranNow.date,
        tehran_time: tehranNow.time,
        reason: "inbox_query_error",
        error: "INBOX_QUERY_FAILED", incidentId,
      });
    }

    // Build inbox status map: Map<userId, Map<meetingId, status>>
    const inboxByUser = new Map<string, Map<string, string>>();
    for (const r of allInbox || []) {
      let userMap = inboxByUser.get(r.user_id);
      if (!userMap) { userMap = new Map(); inboxByUser.set(r.user_id, userMap); }
      userMap.set(r.meeting_id, r.status);
    }

    // Group meetings per recipient using the calendar visibility logic
    const recipientMeetingMap = new Map<string, any[]>();
    for (const uid of recipientIds) {
      recipientMeetingMap.set(uid, []);
    }

    for (const m of allMeetings || []) {
      for (const uid of recipientIds) {
        // Creator → always visible
        if (m.user_id === uid) {
          recipientMeetingMap.get(uid)!.push(m);
          continue;
        }
        // Only include meetings the user is related to (participant or observer)
        const isParticipant = (m.participant_user_ids || []).includes(uid);
        const isObserver = (m.notify_users || []).includes(uid);
        if (!isParticipant && !isObserver) continue;
        // Participant/Observer → visible unless inbox says pending/declined
        const userInbox = inboxByUser.get(uid);
        const inboxS = userInbox?.get(m.id);
        if (!EXCLUDED_INBOX_STATUSES.has(inboxS || "")) {
          recipientMeetingMap.get(uid)!.push(m);
        }
      }
    }

    // ── Resolve participant names for all meetings ──
    const allUserIds = new Set<string>();
    for (const [, meetings] of recipientMeetingMap) {
      for (const m of meetings) {
        (m.participant_user_ids || []).forEach((id: string) => allUserIds.add(id));
        (m.notify_users || []).forEach((id: string) => allUserIds.add(id));
        if (m.representative) allUserIds.add(m.representative);
      }
    }

    const profileMap: Record<string, string> = {};
    if (allUserIds.size > 0) {
      const { data: profiles } = await supabase
        .from("profiles")
        .select("user_id, full_name")
        .in("user_id", [...allUserIds]);
      (profiles || []).forEach((p: any) => { profileMap[p.user_id] = p.full_name || ""; });
    }

    // ── Build per-recipient reports ──
    interface MeetingRow {
      time: string;
      subject: string;
      location: string;
      participants: string;
    }

    interface RecipientReport {
      user_id: string;
      meetings: any[];
      rows: MeetingRow[];
      meeting_count: number;
      meeting_ids: string[];
      skipped: boolean;
      skip_reason: string | null;
    }

    function buildMeetingRows(meetings: any[]): MeetingRow[] {
      return meetings.map((m: any) => {
        let time = "";
        if (m.start_time) time = m.end_time ? `${m.start_time} تا ${m.end_time}` : m.start_time;
        else if (m.duration) time = m.duration;

        const loc = validLocation(m.location);
        const partIds: string[] = [
          ...(m.participant_user_ids || []),
          ...(m.notify_users || []),
        ];
        const partNames = [...new Set(partIds.map((id: string) => profileMap[id]).filter(Boolean))];
        const participants = partNames.slice(0, 4).join("، ") +
          (partNames.length > 4 ? ` و ${partNames.length - 4} نفر دیگر` : "");

        return { time, subject: m.subject || "—", location: loc, participants };
      });
    }

    const sendEmptyReport = config.send_empty_report !== false; // default true
    const recipientReports: RecipientReport[] = [];

    for (const uid of recipientIds) {
      const userMeetings = recipientMeetingMap.get(uid) || [];
      const userRows = buildMeetingRows(userMeetings);
      const meetingIds = userMeetings.map((m: any) => m.id);
      const hasNoMeetings = userMeetings.length === 0;
      const skipped = hasNoMeetings && !sendEmptyReport;

      recipientReports.push({
        user_id: uid,
        meetings: userMeetings,
        rows: userRows,
        meeting_count: userMeetings.length,
        meeting_ids: meetingIds,
        skipped,
        skip_reason: skipped ? "no_calendar_meetings_and_empty_report_disabled" : null,
      });
    }

    const totalMeetings = recipientReports.reduce((sum, r) => sum + r.meeting_count, 0);
    const skippedRecipients = recipientReports.filter(r => r.skipped).length;
    const sentRecipients = recipientReports.length - skippedRecipients;

    // ── Jalaali date strings ──
    const jalaaliLong = formatJalaaliDate(tehranYear, tehranMonth, tehranDay, tehranNow.weekdayIndex);
    const jalaaliShort = formatJalaaliShort(tehranYear, tehranMonth, tehranDay);
    const weekday = JALAALI_WEEKDAYS[tehranNow.weekdayIndex];

    // Operational log contains aggregate counts only. Recipient and meeting
    // details remain in their access-controlled business records, not stdout.
    console.info(JSON.stringify({
      timestamp: new Date().toISOString(), severity: "info", component: "send-daily-meetings",
      event: "DAILY_REPORT_SUMMARY", trigger: triggerType, dryRun,
      directRecipientCount: resolved.directRecipientCount,
      selectedGroupCount: resolved.selectedGroupCount,
      deduplicatedRecipientCount: resolved.deduplicatedRecipientCount,
      totalMeetings, skippedRecipients, sentRecipients,
    }));

    // ── Dry run: return without sending ──
    if (dryRun) {
      const { data: recipientProfiles } = await supabase
        .from("profiles")
        .select("user_id, phone")
        .in("user_id", recipientIds);
      const phoneCount = (recipientProfiles || []).filter((p: any) => p.phone).length;
      const noPhoneCount = recipientIds.length - phoneCount;

      const { data: baleMappings } = await supabase
        .from("user_bale_mapping")
        .select("user_id, bale_chat_id")
        .in("user_id", recipientIds);
      const baleCount = (baleMappings || []).filter((m: any) => m.bale_chat_id).length;

      return json({
        ok: true,
        dry_run: true,
        trigger_type: triggerType,
        timezone: TEHRAN_TIMEZONE,
        tehran_date: tehranNow.date,
        tehran_time: tehranNow.time,
        tehran_weekday: tehranNow.weekdayIndex,
        tehran_weekday_label: weekday,
        jalali_date: jalaaliShort,
        jalali_date_long: jalaaliLong,
        configured_time: config.send_time,
        configured_days: config.send_days,
        within_send_window: withinSendWindow,
        within_grace_period: withinGracePeriod,
        already_processed: false,
        selected_user_count: resolved.directRecipientCount,
        selected_group_count: resolved.selectedGroupCount,
        raw_group_members_count: resolved.rawGroupMembersCount,
        unique_group_members_count: resolved.uniqueGroupMembersCount,
        deduplicated_recipient_count: resolved.deduplicatedRecipientCount,
        duplicate_count: resolved.duplicateCount,
        send_empty_report: sendEmptyReport,
        recipients: recipientIds,
        recipient_reports: recipientReports.map(r => ({
          user_id: r.user_id,
          calendar_meeting_count: r.meeting_count,
          meeting_ids: r.meeting_ids,
          skipped: r.skipped,
          skip_reason: r.skip_reason,
        })),
        total_meetings: totalMeetings,
        skipped_recipients: skippedRecipients,
        sent_recipients: sentRecipients,
        notification_targets: config.send_via_notification ? sentRecipients : 0,
        sms_targets: config.send_via_sms ? phoneCount : 0,
        sms_skipped_no_phone: config.send_via_sms ? noPhoneCount : 0,
        bale_targets: config.send_via_bale ? baleCount : 0,
      });
    }

    // ── Per-recipient notification sending ──
    let notifSent = 0;
    if (config.send_via_notification) {
      const titleTpl = config.notification_title_tpl || DEFAULT_NOTIF_TITLE;
      const bodyTpl = config.notification_body_tpl || DEFAULT_NOTIF_BODY;

      const notifRows: any[] = [];
      for (const report of recipientReports) {
        if (report.skipped) continue;

        const userVars = {
          date: jalaaliShort,
          date_long: jalaaliLong,
          weekday,
          count: String(report.meeting_count),
        };

        const notifTitle = renderTemplate(titleTpl, userVars);

        let meetingsList = "";
        if (report.meeting_count === 0) {
          meetingsList = "برای امروز جلسه‌ای در تقویم شما ثبت نشده است.";
        } else {
          meetingsList = report.rows.map((r: MeetingRow) => {
            const parts = [r.time, r.subject];
            if (r.location) parts.push(r.location);
            return `- ${parts.join(" | ")}`;
          }).join("\n");
        }

        const notifMessage = renderTemplate(bodyTpl, { ...userVars, meetings_list: meetingsList });

        notifRows.push({
          user_id: report.user_id,
          title: notifTitle,
          message: notifMessage,
          type: "info",
          read: false,
          created_at: new Date().toISOString(),
        });
      }

      if (notifRows.length > 0) {
        const { error: notifErr } = await supabase.from("notifications").insert(notifRows);
        if (!notifErr) notifSent = notifRows.length;
      }
    }

    // ── Fetch recipient phones for SMS ──
    const { data: recipientProfiles } = await supabase
      .from("profiles")
      .select("user_id, phone")
      .in("user_id", recipientIds);

    const phoneMap: Record<string, string> = {};
    (recipientProfiles || []).forEach((p: any) => { if (p.phone) phoneMap[p.user_id] = p.phone; });

    // ── Per-recipient SMS ──
    let smsSent = 0;
    let smsSkippedNoPhone = 0;
    let smsError: string | null = null;
    if (config.send_via_sms) {
      const smsLineTpl = config.sms_tpl || DEFAULT_SMS_LINE;
      const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

      const { data: providers } = await supabase
        .from("sms_providers")
        .select("id, title, provider_name")
        .eq("is_active", true)
        .eq("is_default", true)
        .limit(1);
      const provider = providers?.[0];

      for (const report of recipientReports) {
        if (report.skipped) continue;

        const phone = phoneMap[report.user_id];
        if (!phone) { smsSkippedNoPhone++; continue; }

        const userVars = {
          date: jalaaliShort,
          date_long: jalaaliLong,
          weekday,
          count: String(report.meeting_count),
        };

        let smsMeetingLines = "";
        if (report.meeting_count === 0) {
          smsMeetingLines = "برای امروز جلسه‌ای در تقویم شما ثبت نشده است.";
        } else {
          smsMeetingLines = report.rows.map((r: MeetingRow) => {
            const locPart = r.location ? ` | ${r.location}` : "";
            return renderTemplate(smsLineTpl, {
              ...userVars,
              time: r.time,
              subject: r.subject,
              location: r.location,
              location_part: locPart,
              participants: r.participants,
            });
          }).join("\n");
        }

        const smsBody = renderTemplate(DEFAULT_SMS_BODY, { ...userVars, meetings_list: smsMeetingLines });
        const mobile = normalizePhone(phone);

        try {
          const smsResp = await dispatchLocalSms(handleSendSms, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "Authorization": `Bearer ${serviceKey}`,
            },
            body: JSON.stringify({
              mode: "send",
              mobiles: [mobile],
              message: smsBody,
              category: "daily_report",
              eventType: "daily_meetings",
              audience: "all",
              context: { report_date: tehranNow.date },
              eventKey: "daily_meetings:" + tehranNow.date + ":" + report.user_id,
            }),
          });

          const smsData = await smsResp.json().catch(() => ({}));
          const diagnostic = dailySmsDiagnostic(smsData);

          if (diagnostic.ok && diagnostic.errorCode === "DEFERRED_BY_SMS_POLICY") {
            // Deferred queue owns the lifecycle. A dispatch log is written only
            // when the queued SMS is actually sent, avoiding orphan "pending" logs.
          } else if (diagnostic.ok) {
            smsSent++;
            const returnIds: string[] = Array.isArray(smsData.returnIds) ? smsData.returnIds : [];
            const providerMessageId = dailyProviderId(returnIds[0]);
            await supabase.from("sms_dispatch_logs").insert({
              target_phone: phone,
              category: "daily_report",
              event_type: "daily_meetings",
              message: smsBody,
              provider_id: provider?.id ?? null,
              provider_name: provider?.title || provider?.provider_name || null,
              status: "sent",
              pack_id: dailyProviderId(smsData.packId),
              cost: dailyProviderCost(smsData.cost),
              raw_response: diagnostic,
              provider_message_id: providerMessageId,
              delivery_status: providerMessageId ? "pending" : null,
            });
          } else {
            smsError = diagnostic.errorCode ?? "SMS_DISPATCH_FAILED";
            await supabase.from("sms_dispatch_logs").insert({
              target_phone: phone,
              category: "daily_report",
              event_type: "daily_meetings",
              message: smsBody,
              provider_id: provider?.id ?? null,
              provider_name: provider?.title || provider?.provider_name || null,
              status: "failed",
              error_text: smsError,
              raw_response: diagnostic,
            });
          }
        } catch {
          reportEdgeFailure("send-daily-meetings", "UNEXPECTED_FAILURE");
          smsError = "SMS_DISPATCH_FAILED";
        }
      }
    }

    // ── Per-recipient Bale ──
    let baleSent = 0;
    let baleError: string | null = null;
    if (config.send_via_bale) {
      const { data: baleCfg } = await supabase
        .from("social_channel_configs")
        .select("bot_token, is_active")
        .eq("channel", "bale")
        .maybeSingle();

      if (!baleCfg?.is_active) {
        baleError = "ربات بله غیرفعال است";
      } else {
        const botToken = (baleCfg?.bot_token ?? "").trim();
        const upstreamUrl = baleBotApiUrl(botToken, "sendMessage");
        if (!upstreamUrl) {
          baleError = "توکن ربات بله تنظیم نشده یا نامعتبر است";
        } else {
          const titleTpl = config.notification_title_tpl || DEFAULT_NOTIF_TITLE;
          const bodyTpl = config.notification_body_tpl || DEFAULT_NOTIF_BODY;

          const { data: mappings } = await supabase
            .from("user_bale_mapping")
            .select("user_id, bale_chat_id")
            .in("user_id", recipientIds);

          const chatMap: Record<string, string> = {};
          (mappings || []).forEach((m: any) => { if (m.bale_chat_id) chatMap[m.user_id] = m.bale_chat_id; });

          for (const report of recipientReports) {
            if (report.skipped) continue;

            const chatId = chatMap[report.user_id];
            if (!chatId) continue;

            const userVars = {
              date: jalaaliShort,
              date_long: jalaaliLong,
              weekday,
              count: String(report.meeting_count),
            };

            const notifTitle = renderTemplate(titleTpl, userVars);

            let meetingsList = "";
            if (report.meeting_count === 0) {
              meetingsList = "برای امروز جلسه‌ای در تقویم شما ثبت نشده است.";
            } else {
              meetingsList = report.rows.map((r: MeetingRow) => {
                const parts = [r.time, r.subject];
                if (r.location) parts.push(r.location);
                return `- ${parts.join(" | ")}`;
              }).join("\n");
            }

            const baleMessage = `${notifTitle}\n\n${renderTemplate(bodyTpl, { ...userVars, meetings_list: meetingsList })}`;

            try {
              const res = await fetch(upstreamUrl, {
                method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ chat_id: chatId, text: baleMessage }),
              });
              await res.body?.cancel().catch(() => undefined);
              if (res.ok) baleSent++;
              else {
                reportEdgeFailure("send-daily-meetings", "UNEXPECTED_FAILURE");
                baleError = "BALE_DELIVERY_FAILED";
              }
            } catch {
              reportEdgeFailure("send-daily-meetings", "UNEXPECTED_FAILURE");
              baleError = "BALE_DELIVERY_FAILED";
            }
          }
        }
      }
    }

    // ── Update run record ──
    await supabase.from("daily_report_runs")
      .update({
        status: "completed",
        completed_at: new Date().toISOString(),
        recipient_count: sentRecipients,
        meeting_count: totalMeetings,
      })
      .eq("run_key", runKey);

    // ── Update last_sent_date ──
    await supabase.from("daily_report_config")
      .update({ last_sent_date: reportDate, updated_at: new Date().toISOString() })
      .eq("id", config.id);

    return json({
      ok: true,
      trigger_type: triggerType,
      timezone: TEHRAN_TIMEZONE,
      tehran_date: tehranNow.date,
      tehran_time: tehranNow.time,
      configured_time: config.send_time,
      within_send_window: withinSendWindow,
      within_grace_period: withinGracePeriod,
      already_processed: false,
      send_empty_report: sendEmptyReport,
      recipient_count: sentRecipients,
      total_recipients: recipientIds.length,
      skipped_recipients: skippedRecipients,
      sent_recipients: sentRecipients,
      total_meetings: totalMeetings,
      notifications_sent: notifSent,
      sms_sent: smsSent,
      sms_skipped_no_phone: smsSkippedNoPhone,
      sms_error: smsError,
      bale_sent: baleSent,
      bale_error: baleError,
      jalali_date: jalaaliShort,
      jalali_date_long: jalaaliLong,
      tehran_weekday: tehranNow.weekdayIndex,
      recipient_reports: recipientReports.map(r => ({
        user_id: r.user_id,
        calendar_meeting_count: r.meeting_count,
        meeting_ids: r.meeting_ids,
        skipped: r.skipped,
        skip_reason: r.skip_reason,
      })),
    });
  } catch {
    return json({ ok: false, error: "DAILY_REPORT_FAILED", incidentId: reportEdgeFailure("send-daily-meetings", "UNHANDLED_EXCEPTION") }, 500);
  }
}));
