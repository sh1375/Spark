import { reportEdgeFailure } from "../_shared/edgeFailure.ts";
import { withCors } from "../_shared/cors.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";
import { requireFullAuthAccess, deniedResponse } from "../_shared/requireFullAuthAccess.ts";
import { normalizeIranPhone } from "../_shared/phone.ts";
import { activePhoneSecurityAdmin,canAdminMutatePhone } from "../_shared/adminPhonePolicy.ts";
import { decodeJwtClaims } from "../_shared/securityPrimitives.ts";
import { boundedBusinessJson } from "../_shared/boundedBusinessJson.ts";

const corsHeaders = {
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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
  if (req.method !== "POST") return Response.json({ ok: false, error: "METHOD_NOT_ALLOWED" }, {
    status: 405, headers: { ...corsHeaders, "Allow": "POST, OPTIONS", "Cache-Control": "no-store" },
  });

  // ── FULL auth access gate ──────────────────────────────────────────────────────
  const authResult = await requireFullAuthAccess(req);
  if (!authResult.ok) return deniedResponse();
  const callerUserId = authResult.userId!;

  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    // Check admin (FULL access already verified by gate)
    const { data: callerProfile } = await supabase
      .from("profiles").select("is_admin,is_security_admin,is_active,account_status").eq("user_id", callerUserId).maybeSingle();
    if (callerProfile?.is_active!==true || callerProfile.account_status!=="ACTIVE" || (callerProfile.is_admin!==true && callerProfile.is_security_admin!==true)) {
      return json({ ok: false, error: "NOT_ADMIN" }, 403);
    }

    const parsed=await boundedBusinessJson(req,4096);
    if(!parsed.ok)return json({ok:false,error:'INVALID_REQUEST'},parsed.status);
    const body=parsed.value;
    const action=body.action??'diagnose';

    // ── Diagnose: list all phone-only orphans ──────────────────────────────
    if (action === "diagnose") {
      const { data: orphans, error } = await supabase.rpc("diagnose_phone_only_orphans");
      if (error) return json({ ok: false, error: "DIAGNOSE_FAILED" }, 500);

      return json({ ok: true, orphans: orphans || [] });
    }

    // ── Repair: delete a phone-only orphan and sync phone to primary user ───
    if (action === "repair") {
      if(!activePhoneSecurityAdmin(callerProfile))return json({ok:false,error:"NOT_SECURITY_ADMIN"},403);
      const claims=decodeJwtClaims((req.headers.get("Authorization")??"").replace(/^Bearer\s+/i,""));
      if(claims?.sub!==callerUserId||claims.aal!=="aal2"||!claims.session_id)return json({ok:false,error:"MFA_STEP_UP_REQUIRED"},403);
      const {data:recent,error:recentError}=await supabase.rpc("has_recent_totp_stepup_grant",{p_user_id:callerUserId,p_session_id:claims.session_id});
      if(recentError||recent!==true)return json({ok:false,error:"MFA_STEP_UP_REQUIRED"},403);
      const orphanUserId = body.orphan_user_id;
      if (typeof orphanUserId!=="string"||! /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orphanUserId)) return json({ ok: false, error: "ORPHAN_USER_ID_REQUIRED" }, 400);

      // 1. Fetch the orphan auth user
      const { data: orphanUser, error: orphanErr } = await supabase.auth.admin.getUserById(orphanUserId);
      if (orphanErr || !orphanUser?.user) {
        return json({ ok: false, error: "ORPHAN_NOT_FOUND" }, 404);
      }

      const orphanPhone = orphanUser.user.phone || "";

      // 2. Verify it's truly an orphan: no email, has phone, no profile
      if (orphanUser.user.email) {
        return json({ ok: false, error: "ORPHAN_HAS_EMAIL", detail: "This auth user has an email and is not a phone-only orphan" }, 400);
      }
      if (!orphanPhone) {
        return json({ ok: false, error: "ORPHAN_NO_PHONE" }, 400);
      }

      const { data: orphanProfile, error: orphanProfileError } = await supabase
        .from("profiles").select("user_id").eq("user_id", orphanUserId).maybeSingle();
      if (orphanProfileError) return json({ok:false,error:"ORPHAN_VERIFY_UNAVAILABLE"},503);
      if (orphanProfile) {
        return json({ ok: false, error: "ORPHAN_HAS_PROFILE", detail: "This auth user has a profile and is not an orphan" }, 400);
      }

      // 3. Check for dependent records
      const { data: depCheck,error:depError } = await supabase.rpc("diagnose_phone_only_orphans");
      if(depError||!Array.isArray(depCheck))return json({ok:false,error:"ORPHAN_VERIFY_UNAVAILABLE"},503);
      const orphanRow = (depCheck || []).find((r: { auth_user_id: string }) => r.auth_user_id === orphanUserId);
      if (orphanRow?.has_dependent_records !== false) {
        return json({ ok: false, error: "ORPHAN_HAS_DEPENDENT_RECORDS", detail: "Cannot delete: user has meetings, minutes, tasks, or messages" }, 400);
      }

      // 4. Find primary profile with same phone
      const normalizedOrphanPhone=normalizeIranPhone(orphanPhone);
      if(!normalizedOrphanPhone)return json({ok:false,error:"INVALID_PHONE"},400);
      const { data: primaryProfile,error:primaryProfileError } = await supabase
        .from("profiles")
        .select("user_id,phone,is_admin,is_security_admin,is_active,account_status")
        .eq("normalized_phone",normalizedOrphanPhone)
        .maybeSingle();

      if (primaryProfileError || !primaryProfile) {
        return json({ ok: false, error: "NO_PRIMARY_PROFILE", detail: "No active profile found with matching phone" }, 404);
      }

      if(!canAdminMutatePhone(callerUserId,primaryProfile.user_id,callerProfile,primaryProfile)||normalizeIranPhone(primaryProfile.phone)!==normalizedOrphanPhone)return json({ok:false,error:"PHONE_CHANGE_ACCESS"},403);

      // 5. Confirm primary auth user exists
      const { data: primaryAuth, error: primaryAuthErr } = await supabase.auth.admin.getUserById(primaryProfile.user_id);
      if (primaryAuthErr || !primaryAuth?.user) {
        return json({ ok: false, error: "PRIMARY_AUTH_NOT_FOUND" }, 404);
      }

      const currentPrimaryPhone=normalizeIranPhone(primaryAuth.user.phone);
      if(currentPrimaryPhone&&currentPrimaryPhone!==normalizedOrphanPhone)return json({ok:false,error:"AUTH_PHONE_CONFLICT"},409);

      // Repeat the exact role and target checks before the destructive call.
      const {data:latestCaller,error:latestCallerError}=await supabase.from("profiles").select("is_security_admin,is_active,account_status").eq("user_id",callerUserId).maybeSingle();
      const {data:latestTarget,error:latestTargetError}=await supabase.from("profiles").select("phone,is_admin,is_security_admin,is_active,account_status").eq("user_id",primaryProfile.user_id).maybeSingle();
      const {data:latestOrphan,error:latestOrphanError}=await supabase.rpc("diagnose_phone_only_orphans");
      if(latestCallerError||latestTargetError||latestOrphanError||!canAdminMutatePhone(callerUserId,primaryProfile.user_id,latestCaller,latestTarget)||
        normalizeIranPhone(latestTarget?.phone)!==normalizedOrphanPhone||!Array.isArray(latestOrphan)||!latestOrphan.some((r:{auth_user_id:string;has_dependent_records:boolean})=>r.auth_user_id===orphanUserId&&r.has_dependent_records===false)){
        return json({ok:false,error:"ORPHAN_VERIFY_UNAVAILABLE"},403);
      }

      // 6. Delete the orphan auth user via Admin API
      const { error: deleteErr } = await supabase.auth.admin.deleteUser(orphanUserId);
      if (deleteErr) {
        return json({ ok: false, error: "DELETE_FAILED", incidentId: reportEdgeFailure("phone-orphan-repair","DELETE_FAILED") }, 500);
      }

      // The destructive repair spans Auth and profile services; recheck after
      // orphan deletion as well, and record a partial outcome instead of
      // mutating a target whose privilege/phone changed while deletion ran.
      const {data:postDeleteActor,error:postDeleteActorError}=await supabase.from("profiles").select("is_security_admin,is_active,account_status").eq("user_id",callerUserId).maybeSingle();
      const {data:postDeleteTarget,error:postDeleteTargetError}=await supabase.from("profiles").select("phone,is_admin,is_security_admin,is_active,account_status").eq("user_id",primaryProfile.user_id).maybeSingle();
      if(postDeleteActorError||postDeleteTargetError||!canAdminMutatePhone(callerUserId,primaryProfile.user_id,postDeleteActor,postDeleteTarget)||normalizeIranPhone(postDeleteTarget?.phone)!==normalizedOrphanPhone) {
        try{await supabase.from("phone_auth_sync_repairs").insert({user_id:primaryProfile.user_id,related_auth_user_id:orphanUserId,operation_type:"repair_phone_orphan",masked_phone:maskPhone(normalizedOrphanPhone),status:"NEEDS_ADMIN_REVIEW",last_error_code:"TARGET_CHANGED"});}catch{}
        return json({ok:false,orphan_deleted:true,phone_synced:false,error:"TARGET_CHANGED"},409);
      }

      // 7. Sync phone to primary auth user via raw fetch
      const authBaseUrl = Deno.env.get("SUPABASE_INTERNAL_URL") ?? Deno.env.get("SUPABASE_URL") ?? "http://kong:8000";
      const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

      let syncSuccess = false;
      let syncStatus = 0;
      let syncIncidentId: string | null = null;

      try {
        const syncResp = await fetch(
          `${authBaseUrl}/auth/v1/admin/users/${primaryProfile.user_id}`,
          {
            method: "PUT", redirect: "error", cache: "no-store",
            headers: {
              "Content-Type": "application/json",
              "apikey": serviceRoleKey,
              "Authorization": `Bearer ${serviceRoleKey}`,
            },
            body: JSON.stringify({
              phone: `+${normalizedOrphanPhone}`,
              phone_confirm: true,
            }),
            signal: AbortSignal.timeout(10000),
          },
        );
        syncStatus = syncResp.status;
        await syncResp.body?.cancel().catch(() => {});
        syncSuccess = syncResp.ok;
        if (!syncSuccess) syncIncidentId = reportEdgeFailure("phone-orphan-repair","SYNC_FAILED");
      } catch (fetchErr) {
        syncIncidentId = reportEdgeFailure("phone-orphan-repair","SYNC_FAILED");
      }

      // A transport response alone is not proof of confirmed phone state.
      const {data:verifiedPrimary,error:verifyError}=await supabase.auth.admin.getUserById(primaryProfile.user_id);
      syncSuccess=!verifyError&&normalizeIranPhone(verifiedPrimary?.user?.phone)===normalizedOrphanPhone&&Boolean(verifiedPrimary?.user?.phone_confirmed_at);
      if(!syncSuccess&&!syncIncidentId)syncIncidentId=reportEdgeFailure("phone-orphan-repair","SYNC_FAILED");

      // 8. Audit
      try {
        await supabase.from("audit_log").insert({
          user_id: callerUserId,
          entity_name: "user",
          entity_id: primaryProfile.user_id,
          details: `Deleted phone-only orphan ${orphanUserId}, synced phone ${maskPhone(normalizedOrphanPhone)} to primary. Sync status: ${syncStatus}`,
          severity: "warning",
        });
      } catch { /* best-effort */ }

      // 9. Record in repair queue
      try {
        await supabase.from("phone_auth_sync_repairs").insert({
          user_id: primaryProfile.user_id,
          related_auth_user_id: orphanUserId,
          operation_type: "repair_phone_orphan",
          masked_phone: maskPhone(normalizedOrphanPhone),
          status: syncSuccess ? "RESOLVED" : "NEEDS_ADMIN_REVIEW",
          last_error_code: syncSuccess ? null : `SYNC_${syncStatus}`,
        });
      } catch { /* best-effort */ }

      return json({
        ok: syncSuccess,
        orphan_deleted: true,
        primary_user_id: primaryProfile.user_id,
        phone_synced: syncSuccess,
        sync_status: syncStatus,
        incidentId: syncIncidentId,
      },syncSuccess?200:502);
    }

    return json({ ok: false, error: "INVALID_ACTION" }, 400);
  } catch (err: unknown) {
    return json({ ok: false, error: "INTERNAL_ERROR", incidentId: reportEdgeFailure("phone-orphan-repair","UNEXPECTED_FAILURE") }, 500);
  }
}));
