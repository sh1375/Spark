import { reportEdgeFailure } from "../_shared/edgeFailure.ts";
import { withCors } from "../_shared/cors.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";
import { requireFullAuthAccess, deniedResponse } from "../_shared/requireFullAuthAccess.ts";
import { normalizeIranPhone } from "../_shared/phone.ts";
import { boundedBusinessJson } from "../_shared/boundedBusinessJson.ts";


const corsHeaders = {
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function maskPhone(phone: string): string {
  if (!phone || phone.length <= 4) return "***";
  return phone.slice(0, 3) + "****" + phone.slice(-4);
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  // ── FULL auth access gate ──────────────────────────────────────────────────────
  const authResult = await requireFullAuthAccess(req);
  if (!authResult.ok) return deniedResponse();
  const callerUserId = authResult.userId!;

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" } });

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    if (req.method !== "POST") return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);

    const parsed = await boundedBusinessJson(req, 4096);
    if (!parsed.ok) return json({ ok: false, error: 'INVALID_BODY' }, parsed.status);
    const body = parsed.value;
    const targetUserId = body.user_id;
    const newPhone = body.new_phone;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (typeof targetUserId !== "string" || !uuid.test(targetUserId)) return json({ ok: false, error: "USER_ID_REQUIRED" }, 400);
    if (typeof newPhone !== "string" || newPhone.length > 32) return json({ ok: false, error: "NEW_PHONE_REQUIRED" }, 400);
    const normalized = normalizeIranPhone(newPhone);
    if (!normalized || !/^989\d{9}$/.test(normalized)) return json({ ok: false, error: "INVALID_PHONE" }, 400);

    // Every operation is evaluated under the authenticated caller, never service-role
    // context. A dedicated challenge precedes native TOTP; the exact target and phone
    // are bound to a single native session generation and consumed atomically.
    const userClient = authResult.userClient!;
    if (body.mode === "begin") {
      const { data, error } = await userClient.rpc("spark_begin_admin_phone_change_v1", { p_target: targetUserId, p_phone: normalized });
      if (error) return json({ ok: false, error: "PHONE_CHANGE_UNAVAILABLE" }, 503);
      if (!data?.ok) return json({ ok: false, error: data?.error === "PHONE_CHANGE_RATE_LIMITED" ? "PHONE_CHANGE_RATE_LIMITED" : "PHONE_CHANGE_ACCESS" }, data?.error === "PHONE_CHANGE_RATE_LIMITED" ? 429 : 403);
      return json({ ok: true, proof_id: data.proof_id });
    }
    if (body.mode !== "complete" || typeof body.proof_id !== "string" || !uuid.test(body.proof_id)) {
      return json({ ok: false, error: "STEP_UP_REQUIRED" }, 403);
    }
    const { data: approval, error: approvalError } = await userClient.rpc("spark_consume_admin_phone_change_v1", {
      p_target: targetUserId, p_phone: normalized, p_proof: body.proof_id,
    });
    if (approvalError) return json({ ok: false, error: "PHONE_CHANGE_UNAVAILABLE" }, 503);
    if (approval?.ok !== true) return json({ ok: false, error: approval?.error === "PHONE_CHANGE_ACCESS" ? "PHONE_CHANGE_ACCESS" : "STEP_UP_REQUIRED" }, 403);

    // 2. Check uniqueness in profiles
    const { data: profileConflict } = await supabase
      .from("profiles")
      .select("user_id")
      .neq("user_id", targetUserId)
      .filter("phone", "eq", normalized)
      .maybeSingle();
    if (profileConflict) {
      return json({ ok: false, error: "PHONE_USED_BY_OTHER_PROFILE" }, 409);
    }

    // 3. Check uniqueness in auth.users
    const { data: authUsers } = await supabase.auth.admin.listUsers();
    const authConflict = authUsers?.users?.find(
      (u: { id: string; phone?: string }) =>
        u.id !== targetUserId && normalizeIranPhone(u.phone) === normalized,
    );
    if (authConflict) {
      return json({ ok: false, error: "PHONE_USED_BY_OTHER_AUTH_USER" }, 409);
    }

    // 4. Verify target auth user exists
    const { data: targetAuth, error: targetErr } = await supabase.auth.admin.getUserById(targetUserId);
    if (targetErr || !targetAuth?.user) {
      return json({ ok: false, error: "AUTH_USER_NOT_FOUND" }, 404);
    }

    // Recheck target and actor immediately before the cross-service mutation.
    // The database proof is consumed; a failed check always requires a fresh proof.
    const { data: callerProfile, error: callerError } = await supabase.from("profiles")
      .select("is_security_admin,is_active,account_status").eq("user_id", callerUserId).maybeSingle();
    const { data: targetProfile, error: targetError } = await supabase.from("profiles")
      .select("is_admin,is_security_admin,is_active,account_status").eq("user_id", targetUserId).maybeSingle();
    if (callerError || targetError || callerUserId === targetUserId ||
        callerProfile?.is_security_admin !== true || callerProfile.is_active !== true || callerProfile.account_status !== "ACTIVE" ||
        targetProfile?.is_admin !== false || targetProfile.is_security_admin !== false || targetProfile.is_active !== true || targetProfile.account_status !== "ACTIVE") {
      return json({ ok: false, error: "PHONE_CHANGE_ACCESS" }, 403);
    }

    // 5. Update auth.users.phone via Admin API (raw fetch)
    const authBaseUrl = Deno.env.get("SUPABASE_INTERNAL_URL") ?? Deno.env.get("SUPABASE_URL") ?? "http://kong:8000";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const e164 = `+${normalized}`;

    let authSuccess = false;
    let authStatus = 0;
    let authIncidentId: string | null = null;

    try {
      const authResp = await fetch(
        `${authBaseUrl}/auth/v1/admin/users/${targetUserId}`,
        {
          method: "PUT", redirect: "error", cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            "apikey": serviceRoleKey,
            "Authorization": `Bearer ${serviceRoleKey}`,
          },
          body: JSON.stringify({ phone: e164, phone_confirm: true }),
          signal: AbortSignal.timeout(10000),
        },
      );
      authStatus = authResp.status;
      authSuccess = authResp.ok;
      await authResp.body?.cancel().catch(() => {});
      if (!authSuccess) authIncidentId = reportEdgeFailure("change-user-phone","AUTH_UPDATE_FAILED");
    } catch (fetchErr) {
      authIncidentId = reportEdgeFailure("change-user-phone","AUTH_UPDATE_FAILED");
    }

    if (!authSuccess) {
      // Auth failed — do NOT update profile, record repair queue
      try {
        await supabase.from("phone_auth_sync_repairs").insert({
          user_id: targetUserId,
          operation_type: "change_phone",
          masked_phone: maskPhone(normalized),
          status: "NEEDS_ADMIN_REVIEW",
          last_error_code: `AUTH_${authStatus}`,
        });
      } catch { /* best-effort */ }

      return json({ ok: false, error: "AUTH_UPDATE_FAILED", status: authStatus, incidentId: authIncidentId }, 500);
    }

    // Notify the affected account after the Auth write, including cases
    // where the later profile sync requires repair. No phone number, OTP,
    // admin identity or credential appears in the notification.
    if (normalizeIranPhone(targetAuth.user.phone) !== normalized) {
      try {
        const { error: noticeError } = await supabase.from("notifications").insert({
          user_id: targetUserId,
          title: "اطلاعات احراز هویت تغییر یافت",
          message: "شماره تلفن احراز هویت حساب شما به‌روزرسانی شد. اگر این تغییر را انتظار نداشتید، فوراً با مدیر امنیت تماس بگیرید.",
          type: "system",
          read: false,
        });
        if (noticeError) console.error("[change-user-phone] security notice unavailable");
      } catch {
        console.error("[change-user-phone] security notice unavailable");
      }
    }

    // 6. Update profiles.phone
    const { error: profileUpdateErr } = await supabase
      .from("profiles")
      .update({ phone: normalized })
      .eq("user_id", targetUserId);

    if (profileUpdateErr) {
      // Auth succeeded but profile failed — record repair queue
      try {
        await supabase.from("phone_auth_sync_repairs").insert({
          user_id: targetUserId,
          operation_type: "change_phone",
          masked_phone: maskPhone(normalized),
          status: "PENDING",
          last_error_code: "PROFILE_UPDATE_FAILED",
        });
      } catch { /* best-effort */ }

      try {
        await supabase.from("audit_log").insert({
          user_id: callerUserId,
          entity_name: "user",
          entity_id: targetUserId,
          details: `Auth phone updated to ${maskPhone(normalized)} but profile update failed. Repair queue entry created.`,
          severity: "error",
        });
      } catch { /* best-effort */ }

      return json({ ok: false, error: "PROFILE_UPDATE_FAILED_AUTH_UPDATED", detail: "Auth phone was updated but profile update failed. Repair queue entry created." }, 500);
    }

    // 7. Verify both
    const { data: verifyAuth } = await supabase.auth.admin.getUserById(targetUserId);
    const { data: verifyProfile } = await supabase
      .from("profiles").select("phone").eq("user_id", targetUserId).maybeSingle();

    const authPhoneOk = normalizeIranPhone(verifyAuth?.user?.phone) === normalized;
    const profilePhoneOk = normalizeIranPhone(verifyProfile?.phone) === normalized;

    if (!authPhoneOk || !profilePhoneOk) {
      try {
        await supabase.from("phone_auth_sync_repairs").insert({
          user_id: targetUserId,
          operation_type: "change_phone",
          masked_phone: maskPhone(normalized),
          status: "NEEDS_ADMIN_REVIEW",
          last_error_code: "VERIFY_MISMATCH",
        });
      } catch { /* best-effort */ }

      return json({ ok: false, error: "VERIFY_FAILED", detail: { auth_phone_ok: authPhoneOk, profile_phone_ok: profilePhoneOk } }, 500);
    }

    // 8. Audit
    try {
      await supabase.from("audit_log").insert({
        user_id: callerUserId,
        module: "security",
        action: "change_phone",
        entity_name: "user",
        entity_id: targetUserId,
        details: `Phone changed to ${maskPhone(normalized)} for user ${targetUserId}`,
        severity: "warning",
      });
    } catch { /* best-effort */ }

    return json({ ok: true, message: "PHONE_CHANGED", masked_phone: maskPhone(normalized) });
  } catch (err: unknown) {
    return json({ ok: false, error: "INTERNAL_ERROR", incidentId: reportEdgeFailure("change-user-phone","UNEXPECTED_FAILURE") }, 500);
  }
}));
