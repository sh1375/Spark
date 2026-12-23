import { withCors } from "../_shared/cors.ts";
import { connectionHeaders } from "../_shared/sessionConnection.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";

const corsHeaders = {
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store", "Pragma": "no-cache" },
});

function adminClient() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

function jwtPayload(token: string): { sub?: string; session_id?: string } | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/")));
  } catch { return null; }
}

function normalizeHeartbeatSeconds(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 300;
  return Math.min(3600, Math.max(30, Math.trunc(parsed)));
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  const token = authHeader.slice(7);
  const payload = jwtPayload(token);
  if (!payload?.sub || !payload?.session_id) return json({ ok: false, error: "UNAUTHORIZED" }, 401);

  const admin = adminClient();
  const { data: { user }, error } = await admin.auth.getUser(token);
  if (error || !user) return json({ ok: false, error: "UNAUTHORIZED" }, 401);

  const userId = user.id;
  const sessionId = payload.session_id;
  const userClient = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { headers: { ...connectionHeaders(req), Authorization: `Bearer ${token}` } },
  });
  const { data: accessState, error: accessError } = await userClient.rpc("get_my_auth_access_state_v3");
  if (accessError || !accessState || accessState.access_level !== "FULL") {
    return json({ ok: false, error: "AUTH_ACCESS_RESTRICTED" }, 403);
  }

  try {
    const body = await req.json() as { mode?: string; session_id?: string; reason?: string };

    // ── MODE: list ──────────────────────────────────────────────────────────
    // Use get_user_session_security_state with explicit user binding (not auth.uid()-dependent)
    if (body.mode === "list") {
      const { data, error } = await admin.rpc("get_user_session_security_state", { p_user_id: userId });
      if (error || !data?.ok) return json({ ok: false, error: "SESSION_STATE_UNAVAILABLE" }, 500);
      return json({ ...data, current_session_id: sessionId });
    }

    // ── MODE: heartbeat ─────────────────────────────────────────────────────
    if (body.mode === "heartbeat") {
      // Best-effort network evidence is bound again to the verified caller by the RPC.
      // It must never extend session lifetime or affect access decisions.

      const { data: settings, error: settingsError } = await admin
        .from("auth_security_settings")
        .select("session_idle_timeout_minutes,session_management_enabled,session_heartbeat_interval_seconds")
        .eq("id", 1)
        .maybeSingle();
      if (settingsError || !settings) return json({ ok: false, error: "SESSION_POLICY_UNAVAILABLE" }, 500);

      const heartbeatIntervalSeconds = normalizeHeartbeatSeconds(settings.session_heartbeat_interval_seconds);
      if (settings.session_management_enabled !== true) {
        return json({
          ok: true,
          session_management: false,
          heartbeat_interval_seconds: heartbeatIntervalSeconds,
        });
      }

      const { data: profile, error: profileError } = await admin
        .from("profiles")
        .select("auth_epoch")
        .eq("user_id", userId)
        .maybeSingle();
      if (profileError || !profile) return json({ ok: false, error: "PROFILE_NOT_FOUND" }, 401);

      const epoch = profile.auth_epoch ?? 1;
      const idleMinutes = settings.session_idle_timeout_minutes ?? 480;
      const { data, error } = await admin.rpc("touch_session_security_state", {
        p_session_id: sessionId,
        p_user_id: userId,
        p_auth_epoch: epoch,
        p_idle_timeout_minutes: idleMinutes,
      });
      if (error || !data?.ok) return json({ ok: false, error: data?.error ?? "HEARTBEAT_FAILED" }, 401);
      try {
        const hints = (body as { client_hints?: unknown }).client_hints;
        const { error: contextError } = await userClient.rpc("record_my_session_connection_v1", { p_client_hints: hints ?? {} });
        if (contextError) console.error('[session-context] persistence failed');
      } catch { console.error('[session-context] persistence failed'); }
      return json({
        ok: true,
        session_management: true,
        heartbeat_interval_seconds: heartbeatIntervalSeconds,
        idle_expiry_at: data.idle_expiry_at,
        absolute_expiry_at: data.absolute_expiry_at,
      });
    }

    // ── MODE: revoke_one ────────────────────────────────────────────────────
    if (body.mode === "revoke_one") {
      if (!body.session_id) return json({ ok: false, error: "SESSION_ID_REQUIRED" }, 400);
      const { data, error } = await admin.rpc("revoke_session_security_state", {
        p_session_id: body.session_id, p_user_id: userId, p_reason: body.reason ?? "user_revoke",
      });
      if (error || !data?.ok) return json({ ok: false, error: data?.error ?? "REVOKE_FAILED" }, 400);
      return json({ ok: true });
    }

    // ── MODE: cleanup_history ───────────────────────────────────────────────
    if (body.mode === "cleanup_history") {
      const { data: stateData, error: stateError } = await admin.rpc("get_user_session_security_state", { p_user_id: userId });
      if (stateError || !stateData?.ok) return json({ ok: false, error: "SESSION_STATE_UNAVAILABLE" }, 500);

      const historicalSessionIds = (Array.isArray(stateData.sessions) ? stateData.sessions : [])
        .filter((session: { session_id?: string; status?: string }) =>
          typeof session.session_id === "string" &&
          session.session_id !== sessionId &&
          session.status !== "active"
        )
        .map((session: { session_id: string }) => session.session_id);

      if (historicalSessionIds.length === 0) return json({ ok: true, deleted_count: 0 });

      const { data: deletedRows, error: deleteError } = await admin
        .from("session_security_state")
        .delete()
        .eq("user_id", userId)
        .in("session_id", historicalSessionIds)
        .neq("session_id", sessionId)
        .select("session_id");

      if (deleteError) return json({ ok: false, error: "CLEANUP_FAILED" }, 500);
      return json({ ok: true, deleted_count: deletedRows?.length ?? 0 });
    }

    // ── MODE: revoke_others ────────────────────────────────────────────────
    if (body.mode === "revoke_others") {
      const { data, error } = await admin.rpc("revoke_other_sessions", {
        p_user_id: userId, p_keep_session_id: sessionId,
      });
      if (error || !data?.ok) return json({ ok: false, error: "REVOKE_FAILED" }, 400);
      return json({ ok: true, revoked_count: data.revoked_count });
    }

    // ── MODE: revoke_all ────────────────────────────────────────────────────
    if (body.mode === "revoke_all") {
      const { data, error } = await admin.rpc("revoke_all_sessions", { p_user_id: userId });
      if (error || !data?.ok) return json({ ok: false, error: "REVOKE_FAILED" }, 400);
      return json({ ok: true, revoked_count: data.revoked_count });
    }

    // ── MODE: admin_revoke (requires FULL + step-up + audit) ────────────────
    if (body.mode === "admin_revoke") {
      if (!body.session_id) return json({ ok: false, error: "SESSION_ID_REQUIRED" }, 400);
      const body2 = body as { target_user_id?: string; reason?: string };
      if (!body2.target_user_id) return json({ ok: false, error: "TARGET_USER_ID_REQUIRED" }, 400);

      const { data: accessState } = await admin.rpc("get_my_auth_access_state_v3");
      if (!accessState || accessState.access_level !== 'FULL') {
        return json({ ok: false, error: 'FULL_ACCESS_REQUIRED' }, 403);
      }
      const { data: totpGrant } = await admin.rpc("has_recent_totp_stepup_grant", {
        p_user_id: userId, p_session_id: sessionId,
      });
      if (!totpGrant) return json({ ok: false, error: 'STEP_UP_REQUIRED' }, 403);

      const { data, error } = await admin.rpc("admin_revoke_user_session", {
        p_admin_user_id: userId,
        p_target_user_id: body2.target_user_id,
        p_session_id: body.session_id,
        p_reason: body.reason ?? 'admin_revoke',
      });
      if (error || !data?.ok) return json({ ok: false, error: data?.error ?? 'ADMIN_REVOKE_FAILED' }, 400);
      return json({ ok: true });
    }

    return json({ ok: false, error: "INVALID_MODE" }, 400);
  } catch {
    return json({ ok: false, error: "SESSION_OPERATION_FAILED" }, 500);
  }
}));
