import { handleSendSms } from "../send-sms/handler.ts";
import { dispatchLocalSms } from "../_shared/localSms.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";
import { Webhook } from "https://esm.sh/standardwebhooks@1.0.0";
import { sendBaleAuthCode } from "../_shared/send-bale-auth-code.ts";
import { normalizeIranPhone } from "../_shared/phone.ts";


const HOOK_DEADLINE_MS = 4500;

function maskPhone(phone: string): string {
  if (!phone || phone.length <= 4) return "***";
  return phone.slice(0, 3) + "****" + phone.slice(-4);
}

function remainingMs(deadlineAt: number): number {
  return Math.max(0, deadlineAt - Date.now());
}

function errorResponse(httpCode: number, message: string) {
  return new Response(
    JSON.stringify({ error: { http_code: httpCode, message } }),
    { status: httpCode, headers: { "Content-Type": "application/json" } },
  );
}

function successResponse() {
  return new Response(
    JSON.stringify({}),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

async function completeWithoutSms(supabase: ReturnType<typeof createClient>, webhookId: string): Promise<Response> {
  const { error: completeErr } = await supabase.rpc(
    "complete_auth_hook_event", { p_webhook_id: webhookId },
  );
  if (completeErr) {
    await supabase.rpc("mark_sent_unconfirmed_auth_hook_event", { p_webhook_id: webhookId });
  }
  return successResponse();
}

Deno.serve(async (req: Request) => {
  const deadlineAt = Date.now() + HOOK_DEADLINE_MS;

  // Only POST and OPTIONS are allowed; reject all other methods immediately
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200 });
  }
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: { http_code: 405, message: "Method not allowed" } }), {
      status: 405,
      headers: { "Content-Type": "application/json" },
    });
  }

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );

  try {
    const secret = Deno.env.get("SEND_SMS_HOOK_SECRET");
    if (!secret) {
      console.log("[auth-send-sms-hook] SEND_SMS_HOOK_SECRET not configured");
      return errorResponse(500, "Hook secret not configured");
    }

    const base64Secret = secret.replace(/^v1,whsec_/, "");
    const rawBody = await req.text();

    const webhook = new Webhook(base64Secret);
    try {
      webhook.verify(rawBody, Object.fromEntries(req.headers));
    } catch {
      console.log("[auth-send-sms-hook] invalid webhook signature");
      return errorResponse(401, "Invalid signature");
    }

    const webhookId = req.headers.get("webhook-id") || "";
    if (!webhookId) {
      console.log("[auth-send-sms-hook] missing webhook-id header, rejecting");
      return errorResponse(400, "Missing webhook-id header");
    }

    const body = JSON.parse(rawBody);
    const user = body?.user;
    const sms = body?.sms;

    if (!user || !sms) {
      return errorResponse(400, "Invalid hook payload");
    }

    const phone: string | undefined = user.phone;
    const otp: string | undefined = sms.otp;

    if (!phone || !otp) {
      return errorResponse(400, "Invalid hook payload");
    }

    const maskedPhone = maskPhone(phone);

    let reservation: string;
    try {
      const { data: rpcResult, error: rpcError } = await supabase.rpc(
        "reserve_auth_hook_event",
        { p_webhook_id: webhookId },
      );
      if (rpcError) {
        console.log("[auth-send-sms-hook] idempotency RPC error, fail-closed:", rpcError.message);
        return errorResponse(500, "Idempotency check failed");
      }
      reservation = rpcResult as string;
    } catch (err: any) {
      console.log("[auth-send-sms-hook] idempotency RPC exception, fail-closed:", err?.message);
      return errorResponse(500, "Idempotency check failed");
    }

    if (reservation === "config_error") {
      console.log("[auth-send-sms-hook] idempotency config error, fail-closed");
      return errorResponse(500, "Idempotency config error");
    }

    if (reservation === "already_sent") {
      console.log("[auth-send-sms-hook] duplicate webhook-id already sent:", webhookId);
      return successResponse();
    }

    if (reservation === "locked") {
      console.log("[auth-send-sms-hook] webhook-id locked (processing):", webhookId);
      return errorResponse(503, "Request already processing");
    }

    // ── Check canonical login readiness ─────────────────────────────────────
    const { data: cfgRow, error: cfgErr } = await supabase.rpc("get_public_auth_config");
    if (cfgErr) {
      console.log("[auth-send-sms-hook] config query error, fail-closed:", cfgErr.message);
      await supabase.rpc("fail_auth_hook_event", { p_webhook_id: webhookId, p_error_code: "CONFIG_ERROR" });
      return errorResponse(500, "Configuration check failed");
    }
    const cfg = Array.isArray(cfgRow) ? cfgRow[0] : cfgRow;
    const canonicalReady = cfg?.phone_login_canonical_ready === true;

    if (!canonicalReady) {
      console.log("[auth-send-sms-hook] dispatch not allowed, skipping SMS", maskedPhone);
      return await completeWithoutSms(supabase, webhookId);
    }

    const { data: providerRow, error: providerErr } = await supabase
      .from("system_config")
      .select("value")
      .eq("section", "sms")
      .eq("key", "phone_login_sms_provider_id")
      .maybeSingle();

    if (providerErr) {
      console.log("[auth-send-sms-hook] provider config error, fail-closed:", providerErr.message);
      await supabase.rpc("fail_auth_hook_event", { p_webhook_id: webhookId, p_error_code: "PROVIDER_CONFIG_ERROR" });
      return errorResponse(503, "SMS provider unavailable");
    }

    const providerId = providerRow?.value;
    if (!providerId) {
      console.log("[auth-send-sms-hook] no provider selected, rejecting", maskedPhone);
      await supabase.rpc("fail_auth_hook_event", { p_webhook_id: webhookId, p_error_code: "NO_PROVIDER" });
      return errorResponse(503, "SMS provider unavailable");
    }

    const { data: provider, error: provErr } = await supabase
      .from("sms_providers")
      .select("id, is_active")
      .eq("id", providerId)
      .maybeSingle();

    if (provErr || !provider || !provider.is_active) {
      console.log("[auth-send-sms-hook] provider inactive, rejecting", maskedPhone);
      await supabase.rpc("fail_auth_hook_event", { p_webhook_id: webhookId, p_error_code: "PROVIDER_INACTIVE" });
      return errorResponse(503, "SMS provider unavailable");
    }

    const { data: template } = await supabase
      .from("sms_templates")
      .select("body, is_active")
      .eq("category", "auth")
      .eq("event_type", "login_otp")
      .eq("audience", "all")
      .maybeSingle();

    let message: string;
    if (template?.is_active && template?.body && /\{\{\s*otp\s*\}\}/.test(template.body)) {
      message = template.body.replace(/\{\{\s*otp\s*\}\}/g, otp);
    } else {
      message = `کد ورود شما به سامانه اسپارک: ${otp}\nاین کد را در اختیار دیگران قرار ندهید.`;
    }

    const normalizedPhone = normalizeIranPhone(phone);
    if (!normalizedPhone) {
      console.log("[auth-send-sms-hook] invalid phone format, rejecting", maskedPhone);
      await supabase.rpc("fail_auth_hook_event", { p_webhook_id: webhookId, p_error_code: "INVALID_PHONE" });
      return errorResponse(400, "Invalid phone format");
    }

    // Final delivery gate: direct /auth/v1/otp calls have no short-lived,
    // server-issued grant and therefore cannot trigger an SMS.
    const grantPepper = Deno.env.get("PHONE_RATE_LIMIT_PEPPER") ?? "";
    if (grantPepper.length < 32) {
      await supabase.rpc("fail_auth_hook_event", { p_webhook_id: webhookId, p_error_code: "GRANT_CONFIG_ERROR" });
      return errorResponse(503, "SMS delivery unavailable");
    }
    const phoneHash = await hmacSha256Hex(grantPepper, `native-auth-sms|${normalizedPhone}`);
    const { data: grantConsumed, error: grantError } = await supabase.rpc(
      "consume_native_auth_sms_send_grant_v1",
      { p_phone_hash: phoneHash, p_purpose: "auth_sms" },
    );
    if (grantError || grantConsumed !== true) {
      await supabase.rpc("fail_auth_hook_event", { p_webhook_id: webhookId, p_error_code: "SMS_GRANT_REQUIRED" });
      return errorResponse(403, "SMS delivery not authorized");
    }

    const timeoutMs = Math.min(2500, remainingMs(deadlineAt) - 300);
    if (timeoutMs <= 0) {
      console.log("[auth-send-sms-hook] hook deadline exceeded before provider dispatch");
      await supabase.rpc("fail_auth_hook_event", { p_webhook_id: webhookId, p_error_code: "DEADLINE_EXCEEDED" });
      return errorResponse(504, "Hook deadline exceeded");
    }

    const providerController = new AbortController();
    const providerTimer = setTimeout(() => providerController.abort(), timeoutMs);

    try {
      const sendResp = await dispatchLocalSms(handleSendSms,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!}`,
          },
          body: JSON.stringify({
            mode: "auth_otp",
            providerId,
            mobiles: [normalizedPhone],
            message,
          }),
          signal: providerController.signal,
        },
      );

      clearTimeout(providerTimer);
      const result = await sendResp.json();

      if (!result.ok) {
        await supabase.rpc("fail_auth_hook_event", { p_webhook_id: webhookId, p_error_code: "PROVIDER_ERROR" });
        await supabase.from("sms_dispatch_logs").insert({
          target_phone: normalizedPhone,
          category: "auth",
          event_type: "login_otp",
          audience: "all",
          message: "[AUTH_OTP_REDACTED]",
          status: "failed",
          error_text: "PROVIDER_ERROR",
          provider_id: providerId,
        });
        console.log("[auth-send-sms-hook] dispatch failed for", maskedPhone);
        return errorResponse(502, "SMS dispatch failed");
      }

      // ── Final status tracking ──────────────────────────────────────────
      let finalDispatchStatus: 'sent' | 'sent_unconfirmed' = 'sent';

      const { error: completeErr } = await supabase.rpc(
        "complete_auth_hook_event",
        { p_webhook_id: webhookId },
      );
      if (completeErr) {
        console.log("[auth-send-sms-hook] complete_auth_hook_event failed, attempting sent_unconfirmed");
        const { error: markErr } = await supabase.rpc(
          "mark_sent_unconfirmed_auth_hook_event",
          { p_webhook_id: webhookId },
        );
        if (markErr) {
          console.log("[auth-send-sms-hook] both complete and mark RPCs failed; event remains processing with lock");
          finalDispatchStatus = 'sent_unconfirmed';
        } else {
          finalDispatchStatus = 'sent_unconfirmed';
        }
      }

      // ── Single dispatch log insert ──────────────────────────────────────
      const { error: logError } = await supabase.from("sms_dispatch_logs").insert({
        target_phone: normalizedPhone,
        category: "auth",
        event_type: "login_otp",
        audience: "all",
        message: "[AUTH_OTP_REDACTED]",
        status: finalDispatchStatus,
        provider_id: providerId,
        pack_id: result.packId ?? null,
        message_ids: result.messageIds ?? null,
      });
      if (logError) {
        console.log("[auth-send-sms-hook] dispatch log insert error (sanitized):", logError.message);
      }

      console.log("[auth-send-sms-hook] OTP dispatched for", maskedPhone, "status:", finalDispatchStatus);

      // ── Best-effort Bale OTP delivery (non-blocking) ───────────────────
      if (user?.id) {
        EdgeRuntime.waitUntil(
          sendBaleAuthCode({
            supabase,
            userId: user.id,
            otp,
            purpose: "phone_login",
            eventRef: webhookId,
          }),
        );
      }

      return successResponse();

    } catch (providerErr: any) {
      clearTimeout(providerTimer);
      const isTimeout = providerErr?.name === "AbortError";
      console.log("[auth-send-sms-hook] provider error:", isTimeout ? "timeout" : "error");
      await supabase.rpc("fail_auth_hook_event", { p_webhook_id: webhookId, p_error_code: isTimeout ? "PROVIDER_TIMEOUT" : "PROVIDER_EXCEPTION" });
      return errorResponse(isTimeout ? 504 : 502, isTimeout ? "Provider timeout" : "SMS dispatch failed");
    }

  } catch (err: any) {
    const isTimeout = err?.name === "AbortError";
    console.log("[auth-send-sms-hook] error:", isTimeout ? "timeout" : "internal_error");
    return errorResponse(isTimeout ? 504 : 500, isTimeout ? "Hook timeout" : "Internal error");
  }
});
async function hmacSha256Hex(key: string, value: string): Promise<string> {
  const bytes = new TextEncoder();
  const cryptoKey = await crypto.subtle.importKey(
    "raw", bytes.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", cryptoKey, bytes.encode(value));
  return Array.from(new Uint8Array(signature)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
