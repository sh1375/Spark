import { withCors } from "../_shared/cors.ts";
import { reportEdgeFailure } from "../_shared/edgeFailure.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";
import { requireFullAuthAccess, deniedResponse } from "../_shared/requireFullAuthAccess.ts";
import { normalizeIranPhone } from "../_shared/phone.ts";
import { canAdminMutatePhone } from "../_shared/adminPhonePolicy.ts";
import { boundedBusinessJson } from "../_shared/boundedBusinessJson.ts";


const corsHeaders = {
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function maskPhone(phone: string): string {
  if (phone.length >= 9) {
    return phone.slice(0, 5) + "****" + phone.slice(-2);
  }
  return "****";
}

interface SyncCheckResult {
  ok: boolean;
  error?: string;
  auth_error_message?: string;
  auth_error_status?: number;
  auth_error_code?: string;
  profile_exists?: boolean;
  profile_active?: boolean;
  profile_phone_masked?: string;
  auth_user_exists?: boolean;
  auth_phone_masked?: string | null;
  already_synced?: boolean;
  conflict?: boolean;
  message?: string;
}

const ADMIN_UPDATE_TIMEOUT_MS = 10_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("TIMEOUT")), ms);
    promise.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return new Response(JSON.stringify({ ok: false, error: "METHOD_NOT_ALLOWED" }),
      { status: 405, headers: { "Content-Type": "application/json", ...corsHeaders } });
  }

  // ── FULL auth access gate ──────────────────────────────────────────────────────
  const authResult = await requireFullAuthAccess(req);
  if (!authResult.ok) return deniedResponse();
  const callerId = authResult.userId!;

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

    const supabase = createClient(
      supabaseUrl,
      serviceRoleKey,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    // 1. Verify caller is active admin (FULL access already verified by gate)
    const { data: callerProfile, error: callerProfileErr } = await supabase
      .from("profiles")
      .select("is_admin,is_security_admin,is_active,account_status")
      .eq("user_id", callerId)
      .maybeSingle();

    if (callerProfileErr || !callerProfile || callerProfile.is_active !== true || callerProfile.account_status !== "ACTIVE" || (callerProfile.is_admin !== true && callerProfile.is_security_admin !== true)) {
      return new Response(JSON.stringify({ ok: false, error: "NOT_ADMIN" }),
        { status: 403, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    // 3. Parse request body
    const parsed = await boundedBusinessJson(req,4096);
    if (!parsed.ok) return new Response(JSON.stringify({ok:false,error:"INVALID_REQUEST"}), {status:parsed.status,headers:{"Content-Type":"application/json",...corsHeaders}});
    const body = parsed.value;
    const targetUserId = body.user_id;
    const action = body.action ?? "check";
    if (!["check","begin_sync","sync"].includes(String(action))) return new Response(JSON.stringify({ok:false,error:"INVALID_ACTION"}), {status:400,headers:{"Content-Type":"application/json",...corsHeaders}});

    if (typeof targetUserId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(targetUserId)) {
      return new Response(JSON.stringify({ ok: false, error: "USER_ID_REQUIRED" }),
        { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    // 4. Fetch target profile
    const { data: targetProfile, error: targetErr } = await supabase
      .from("profiles")
      .select("user_id,phone,is_admin,is_security_admin,is_active,account_status")
      .eq("user_id", targetUserId)
      .maybeSingle();

    if (targetErr || !targetProfile) {
      return new Response(JSON.stringify({ ok: false, error: "PROFILE_NOT_FOUND" }),
        { status: 404, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    if (!targetProfile.is_active) {
      return new Response(JSON.stringify({ ok: false, error: "PROFILE_INACTIVE" }),
        { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    // 5. Normalize profile phone
    const normalizedPhone = normalizeIranPhone(targetProfile.phone);
    if (!normalizedPhone || !/^989\d{9}$/.test(normalizedPhone)) {
      return new Response(JSON.stringify({
        ok: false,
        error: "PROFILE_PHONE_INVALID",
        profile_exists: true,
        profile_active: true,
        profile_phone_masked: "",
      } satisfies SyncCheckResult),
        { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    // Reading masked sync status is not a mutation. For direct sync, require
    // the same exact target+phone fresh native proof as the user editor.
    if (action !== "check" && !canAdminMutatePhone(callerId,targetUserId,callerProfile,targetProfile)) {
      return new Response(JSON.stringify({ok:false,error:"PHONE_CHANGE_ACCESS"}),{status:403,headers:{"Content-Type":"application/json",...corsHeaders}});
    }
    const userClient=authResult.userClient!;
    if (action==="begin_sync") {
      const {data,error}=await userClient.rpc("spark_begin_admin_phone_change_v1",{p_target:targetUserId,p_phone:normalizedPhone});
      if(error) return new Response(JSON.stringify({ok:false,error:"PHONE_CHANGE_UNAVAILABLE"}),{status:503,headers:{"Content-Type":"application/json",...corsHeaders}});
      return new Response(JSON.stringify(data?.ok ? {ok:true,proof_id:data.proof_id} : {ok:false,error:"PHONE_CHANGE_ACCESS"}),
        {status:data?.ok?200:403,headers:{"Content-Type":"application/json","Cache-Control":"no-store",...corsHeaders}});
    }
    if (action==="sync") {
      if(typeof body.proof_id!=="string"||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.proof_id)) {
        return new Response(JSON.stringify({ok:false,error:"STEP_UP_REQUIRED"}),{status:403,headers:{"Content-Type":"application/json",...corsHeaders}});
      }
      const {data,error}=await userClient.rpc("spark_consume_admin_phone_change_v1",{p_target:targetUserId,p_phone:normalizedPhone,p_proof:body.proof_id});
      if(error) return new Response(JSON.stringify({ok:false,error:"PHONE_CHANGE_UNAVAILABLE"}),{status:503,headers:{"Content-Type":"application/json",...corsHeaders}});
      if(data?.ok!==true) return new Response(JSON.stringify({ok:false,error:data?.error==="PHONE_CHANGE_ACCESS"?"PHONE_CHANGE_ACCESS":"STEP_UP_REQUIRED"}),{status:403,headers:{"Content-Type":"application/json",...corsHeaders}});
    }

    // 6. Check phone uniqueness via detailed resolver
    const { data: profilePhoneCount, error: countErr } = await supabase
      .rpc("resolve_phone_password_reset_target_detailed", {
        p_normalized_phone: normalizedPhone,
      });

    const resolveRow = Array.isArray(profilePhoneCount) ? profilePhoneCount[0] : profilePhoneCount;
    if (countErr || !resolveRow) {
      return new Response(JSON.stringify({ ok: false, error: "RESOLVE_FAILED" }),
        { status: 500, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    const resolveStatus: string = resolveRow.status;
    const profilePhoneMasked = maskPhone(normalizedPhone);

    // 7. Fetch auth user
    const { data: authUser, error: authErr } = await supabase.auth.admin.getUserById(targetUserId);

    if (authErr || !authUser?.user) {
      const result: SyncCheckResult = {
        ok: false,
        error: "AUTH_USER_NOT_FOUND",
        profile_exists: true,
        profile_active: true,
        profile_phone_masked: profilePhoneMasked,
        auth_user_exists: false,
      };
      return new Response(JSON.stringify(result),
        { status: 404, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    const authPhoneRaw = authUser.user.phone || null;
    const authPhoneNorm = authPhoneRaw ? normalizeIranPhone(authPhoneRaw) : "";
    const authPhoneMasked = authPhoneNorm ? maskPhone(authPhoneNorm) : null;

    // 8. Determine status
    let alreadySynced = false;
    if (authPhoneNorm === normalizedPhone && !!authUser.user.phone_confirmed_at && resolveStatus === "MATCHED") {
      alreadySynced = true;
    }

    let conflict = false;
    if (authPhoneNorm && authPhoneNorm === normalizedPhone && resolveStatus === "AUTH_PROFILE_MISMATCH") {
      conflict = true;
    }

    // 9. Build check response
    const checkResult: SyncCheckResult = {
      ok: true,
      profile_exists: true,
      profile_active: true,
      profile_phone_masked: profilePhoneMasked,
      auth_user_exists: true,
      auth_phone_masked: authPhoneMasked,
      already_synced: alreadySynced,
      conflict,
    };

    if (action === "check") {
      return new Response(JSON.stringify(checkResult),
        { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    // 10. Sync action
    if (action !== "sync") {
      return new Response(JSON.stringify({ ok: false, error: "INVALID_ACTION" }),
        { status: 400, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    if (alreadySynced) {
      return new Response(JSON.stringify({
        ...checkResult,
        ok: true,
        message: "ALREADY_SYNCED",
      }),
        { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    if (conflict) {
      return new Response(JSON.stringify({
        ...checkResult,
        ok: false,
        error: "CONFLICT_PHONE_ON_ANOTHER_USER",
      }),
        { status: 409, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    if (authPhoneNorm && authPhoneNorm !== normalizedPhone) {
      return new Response(JSON.stringify({
        ...checkResult,
        ok: false,
        error: "AUTH_PHONE_CONFLICT",
      }),
        { status: 409, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    if (resolveStatus === "PROFILE_DUPLICATE" || resolveStatus === "AUTH_PHONE_DUPLICATE") {
      return new Response(JSON.stringify({
        ...checkResult,
        ok: false,
        error: "PHONE_DUPLICATE",
      }),
        { status: 409, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    // Recheck the approved exact phone and privilege hierarchy immediately before Auth write.
    const {data:latestCaller,error:latestCallerError}=await supabase.from("profiles").select("is_security_admin,is_active,account_status").eq("user_id",callerId).maybeSingle();
    const {data:latestTarget,error:latestTargetError}=await supabase.from("profiles").select("phone,is_admin,is_security_admin,is_active,account_status").eq("user_id",targetUserId).maybeSingle();
    if(latestCallerError||latestTargetError||!canAdminMutatePhone(callerId,targetUserId,latestCaller,latestTarget)||normalizeIranPhone(latestTarget?.phone)!==normalizedPhone) {
      return new Response(JSON.stringify({ok:false,error:"PHONE_CHANGE_ACCESS"}),{status:403,headers:{"Content-Type":"application/json",...corsHeaders}});
    }
    // 11. Update auth user phone via raw fetch to GoTrue Admin API
    //     (SDK updateUserById returns AuthRetryableFetchError with empty body;
    //      raw fetch lets us capture the real HTTP status, headers, and body.)
    const e164Phone = `+${normalizedPhone}`;

    const authBaseUrl =
      Deno.env.get("SUPABASE_INTERNAL_URL") ??
      Deno.env.get("SUPABASE_URL") ??
      "http://kong:8000";

    // Do not read, forward or log raw Auth responses: they can contain
    // credentials, personally identifiable information or proxy diagnostics.
    interface RawAttemptResult {
      label: string;
      status: number;
      ok: boolean;
    }
    const label = "with_phone_confirm";
    let lastAttempt: RawAttemptResult = { label, status: 0, ok: false };
    try {
      const resp = await fetch(
        `${authBaseUrl}/auth/v1/admin/users/${targetUserId}`,
        {
          method: "PUT", redirect: "error", cache: "no-store",
          headers: {
            "Content-Type": "application/json",
            "apikey": serviceRoleKey,
            "Authorization": `Bearer ${serviceRoleKey}`,
          },
          body: JSON.stringify({ phone: e164Phone, phone_confirm: true }),
          signal: AbortSignal.timeout(ADMIN_UPDATE_TIMEOUT_MS),
        },
      );
      lastAttempt = { label, status: resp.status, ok: resp.ok };
      await resp.body?.cancel().catch(() => undefined);
    } catch { /* an ambiguous update must be reconciled, not retried */ }

    // Reconcile even if the request timed out. A successful response alone
    // cannot establish that the account now has the expected confirmed phone.
    const { data: postUpdateUser, error: postUpdateError } = await supabase.auth.admin.getUserById(targetUserId);
    const postPhoneRaw = postUpdateUser?.user?.phone || null;
    const postPhoneNorm = postPhoneRaw ? normalizeIranPhone(postPhoneRaw) : "";
    const postPhoneMasked = postPhoneNorm ? maskPhone(postPhoneNorm) : null;
    const postPhoneConfirmedAt = postUpdateUser?.user?.phone_confirmed_at || null;
    const attempts: RawAttemptResult[] = [lastAttempt];

    if (postUpdateError || postPhoneNorm !== normalizedPhone || !postPhoneConfirmedAt) {
      const incidentId = reportEdgeFailure("sync-profile-phone-to-auth", "AUTH_UPDATE_FAILED");
      return new Response(JSON.stringify({
        ...checkResult,
        ok: false,
        error: "AUTH_UPDATE_FAILED",
        auth_error_message: "همگام‌سازی شماره در سرویس احراز هویت تأیید نشد.",
        auth_error_status: lastAttempt.status,
        auth_error_code: "AUTH_UPDATE_FAILED",
        incidentId,
        debug_attempts: attempts,
        post_phone_masked: postPhoneMasked,
      }),
        { status: 500, headers: { "Content-Type": "application/json", ...corsHeaders } });
    }

    // 12. Log audit
    try {
      await supabase.from("audit_log").insert({
        user_id: callerId,
        module: "security",
        action: "sync_profile_phone_to_auth",
        entity_name: "user",
        entity_id: targetUserId,
        details: `Sync profile phone ${profilePhoneMasked} to auth user`,
        severity: "warning",
      });
    } catch { /* audit is best-effort */ }

    return new Response(JSON.stringify({
      ...checkResult,
      ok: true,
      message: "SYNCED",
      debug_attempts: attempts,
      post_phone_masked: postPhoneMasked,
      post_phone_confirmed_at: postPhoneConfirmedAt,
    }),
      { status: 200, headers: { "Content-Type": "application/json", ...corsHeaders } });

  } catch {
    const incidentId = reportEdgeFailure("sync-profile-phone-to-auth", "UNEXPECTED_FAILURE");
    return new Response(JSON.stringify({ ok: false, error: "INTERNAL_ERROR", incidentId }),
      { status: 500, headers: { "Content-Type": "application/json", ...corsHeaders } });
  }
}));
