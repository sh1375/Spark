import { reportEdgeFailure } from "../_shared/edgeFailure.ts";
import { withCors } from "../_shared/cors.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2.111.0";
import { requireFullAuthAccess, deniedResponse } from "../_shared/requireFullAuthAccess.ts";

const corsHeaders = {
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
    },
  });
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return Response.json({ ok: false, error: "METHOD_NOT_ALLOWED" }, {
    status: 405, headers: { ...corsHeaders, "Allow": "POST, OPTIONS", "Cache-Control": "no-store" },
  });

  try {
    const authResult = await requireFullAuthAccess(req);
    if (!authResult.ok) return deniedResponse();
    const userId = authResult.userId!;

    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const supabaseServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!supabaseUrl || !supabaseServiceKey) {
      console.error("[bale-link-generate] Supabase service environment is incomplete");
      return json({ ok: false, error: "سرویس اتصال بله آماده نیست" }, 500);
    }

    const admin = createClient(supabaseUrl, supabaseServiceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: channelCfg, error: cfgErr } = await admin
      .from("social_channel_configs")
      .select("bot_username, is_active")
      .eq("channel", "bale")
      .maybeSingle();

    if (cfgErr) {
      reportEdgeFailure("bale-link-generate","CONFIG_FAILED");
      return json({ ok: false, error: "خطا در خواندن تنظیمات" }, 500);
    }
    if (!channelCfg || !channelCfg.is_active) {
      return json({ ok: false, error: "اتصال بله در حال حاضر غیرفعال است" }, 403);
    }

    // Do not issue misleading account-link nonces when neither verified
    // webhook ingress nor a recently successful optional poll receiver exists.
    if (Deno.env.get("BALE_VERIFIED_GATEWAY") !== "true") {
      const poll=await admin.rpc("spark_bale_poll_config_service",{p_action:"status"});
      const last=Date.parse(poll.data?.last_success??"");
      if(poll.error||poll.data?.enabled!==true||poll.data?.last_status!=="ready"||!Number.isFinite(last)||last>Date.now()+5000||Date.now()-last>180000)
        return json({ok:false,errorCode:"BALE_RECEIVER_NOT_READY",error:"دریافت پیام بله آماده نیست؛ لطفاً با مدیر سامانه تماس بگیرید."},503);
    }
    const baleBotUsername = (channelCfg.bot_username ?? "").replace(/^@/, "").trim();
    if (!/^[a-zA-Z0-9_]{3,32}$/.test(baleBotUsername)) {
      return json({ ok: false, error: "bot_username نامعتبر است" }, 500);
    }

    // The database generates, HMACs and stores the one-time nonce using
    // Bale-specific cryptographic material kept in Supabase Vault.
    const { data: nonceData, error: nonceErr } = await admin.rpc(
      "create_bale_link_nonce_service",
      { p_user_id: userId },
    );

    if (nonceErr || !nonceData || nonceData.ok !== true || typeof nonceData.nonce !== "string") {
      const missingCrypto = /BALE_LINK_HMAC_KEY_NOT_CONFIGURED|BALE_CHAT_ENCRYPTION_KEY_NOT_CONFIGURED/.test(nonceErr?.message ?? "");
      const missingRpc = nonceErr?.code === "PGRST202" || nonceErr?.code === "42883";
      const errorCode = missingCrypto ? "BALE_LINK_CRYPTO_NOT_CONFIGURED"
        : missingRpc ? "BALE_LINK_DATABASE_NOT_READY" : "BALE_LINK_GENERATION_FAILED";
      console.error("[bale-link-generate] nonce RPC error:", errorCode);
      return json({ ok: false, errorCode, error: missingCrypto || missingRpc
        ? "سرویس اتصال بله روی سرور آماده نیست؛ با مدیر سامانه تماس بگیرید."
        : "خطا در تولید لینک اتصال" }, missingCrypto || missingRpc ? 503 : 500);
    }

    const nonce = nonceData.nonce as string;
    const expiresAt = nonceData.expires_at as string;
    const url = `https://ble.ir/${baleBotUsername}?start=${encodeURIComponent(nonce)}`;

    return json({ ok: true, url, nonce, expires_at: expiresAt });
  } catch (err) {
    reportEdgeFailure("bale-link-generate","UNEXPECTED_FAILURE");
    return json({ ok: false, error: "خطای داخلی در تولید لینک اتصال" }, 500);
  }
}));
