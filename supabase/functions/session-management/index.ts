import { withCors } from "../_shared/cors.ts";
import { connectionHeaders } from "../_shared/sessionConnection.ts";
import { decodeJwtClaims, isUuid } from "../_shared/securityPrimitives.ts";
import { boundedBusinessJson } from "../_shared/boundedBusinessJson.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";

const corsHeaders = {
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const json = (body: unknown, status = 200, cookie?: string) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store", "Pragma": "no-cache", ...(cookie ? { "Set-Cookie": cookie } : {}) },
});

const REVOKE_COOKIE = "__Secure-spark-session-revoke";
const REVOKE_COOKIE_ATTRIBUTES = "Path=/functions/v1/session-management; Secure; HttpOnly; SameSite=Strict";
const clearRevokeCookie = () => `${REVOKE_COOKIE}=; ${REVOKE_COOKIE_ATTRIBUTES}; Max-Age=0`;
function readRevokeCookie(req: Request): string | null {
  const values = (req.headers.get("Cookie") ?? "").split(";").map(v => v.trim()).filter(v => v.startsWith(REVOKE_COOKIE+"="));
  const value = values.length === 1 ? values[0].slice(REVOKE_COOKIE.length+1) : "";
  return /^[a-f0-9]{64}$/.test(value) ? value : null;
}
const hex = (bytes: Uint8Array) => Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const revokeHash = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value))));


function adminClient() {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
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
  const payload = decodeJwtClaims(token);
  if (!payload || !isUuid(payload.sub) || !isUuid(payload.session_id)) return json({ ok: false, error: "UNAUTHORIZED" }, 401);

  const admin = adminClient();
  const { data: { user }, error } = await admin.auth.getUser(token);
  if (error || !user || user.id !== payload.sub) return json({ ok: false, error: "UNAUTHORIZED" }, 401);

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
    const parsedBody = await boundedBusinessJson(req, 16384);
    if (!parsedBody.ok) return json({ ok: false, error: "INVALID_REQUEST" }, parsedBody.status);
    const body = parsedBody.value as { mode?: string; session_id?: string; reason?: string };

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

    // Remote revocation is a two-stage explicit intent. The browser only carries
    // an HttpOnly token between local sign-out and normal fresh login.
    if (body.mode === "begin_revoke") {
      const command = body as { operation?: unknown; session_id?: unknown };
      if (!["one","others","all"].includes(String(command.operation))) return json({ ok:false,error:"INVALID_REQUEST" },400);
      if (command.operation === "one" && (typeof command.session_id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(command.session_id))) return json({ok:false,error:"INVALID_REQUEST"},400);
      if(command.operation!=="one" && command.session_id!=null) return json({ok:false,error:"INVALID_REQUEST"},400);
      const proof = hex(crypto.getRandomValues(new Uint8Array(32)));
      const { data,error } = await userClient.rpc("spark_begin_session_revoke_v1", {
        p_operation:command.operation,p_target:command.operation==="one"?command.session_id:null,p_hash:await revokeHash(proof),
      });
      if(error) return json({ok:false,error:"SESSION_REVOKE_UNAVAILABLE"},503);
      if(!data?.ok) return json({ok:false,error:data?.error==="RATE_LIMITED"?"RATE_LIMITED":"SESSION_ACCESS"},data?.error==="RATE_LIMITED"?429:403);
      return json({ok:true},200,`${REVOKE_COOKIE}=${proof}; ${REVOKE_COOKIE_ATTRIBUTES}; Max-Age=600`);
    }
    if (body.mode === "pending_revoke" || body.mode === "complete_revoke" || body.mode === "cancel_revoke") {
      const proof = readRevokeCookie(req);
      if (body.mode === "cancel_revoke") {
        if(proof) await userClient.rpc("spark_cancel_session_revoke_v1",{p_hash:await revokeHash(proof)});
        return json({ok:true},200,clearRevokeCookie());
      }
      if (!proof) return body.mode === "pending_revoke" ? json({ok:true,pending:null}) : json({ok:false,error:"STEP_UP_REQUIRED"},403);
      const hash=await revokeHash(proof);
      if (body.mode === "pending_revoke") {
        const {data,error}=await userClient.rpc("spark_pending_session_revoke_v1",{p_hash:hash});
        if(error) return json({ok:false,error:"SESSION_REVOKE_UNAVAILABLE"},503);
        return data?.ok ? json({ok:true,pending:{operation:data.operation,target_session_id:data.target_session_id,ready:data.ready===true}}) : json({ok:true,pending:null},200,clearRevokeCookie());
      }
      const {data,error}=await userClient.rpc("spark_complete_session_revoke_v1",{p_hash:hash});
      if(error) return json({ok:false,error:"SESSION_REVOKE_UNAVAILABLE"},503);
      if(!data?.ok) return json({ok:false,error:data?.error==="REVOKE_FAILED"?"REVOKE_FAILED":"STEP_UP_REQUIRED"},403);
      return json({ok:true,operation:data.operation},200,clearRevokeCookie());
    }
    // Old unproved remote-revocation commands are deliberately refused.
    if (["revoke_one","revoke_others","revoke_all"].includes(String(body.mode))) {
      return json({ok:false,error:"STEP_UP_REQUIRED"},403);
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

    // ── MODE: admin_revoke (requires FULL + step-up + audit) ────────────────
    if (body.mode === "admin_revoke") {
      if (!isUuid(body.session_id)) return json({ ok: false, error: "SESSION_ID_REQUIRED" }, 400);
      const body2 = body as { target_user_id?: string; reason?: string };
      if (!isUuid(body2.target_user_id)) return json({ ok: false, error: "TARGET_USER_ID_REQUIRED" }, 400);
      if (body2.reason !== undefined && (typeof body2.reason !== "string" || body2.reason.length > 512)) return json({ ok: false, error: "INVALID_REQUEST" }, 400);

      // Reuse the already verified caller-context access decision above.
      if (!accessState || accessState.access_level !== 'FULL') {
        return json({ ok: false, error: 'FULL_ACCESS_REQUIRED' }, 403);
      }
      const { data: totpGrant, error: grantError } = await admin.rpc("has_recent_totp_stepup_grant", {
        p_user_id: userId, p_session_id: sessionId,
      });
      if (grantError || totpGrant !== true) return json({ ok: false, error: 'STEP_UP_REQUIRED' }, 403);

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
