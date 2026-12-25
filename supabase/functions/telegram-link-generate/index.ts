import { telegramConnectUrl } from "../_shared/telegramUrls.ts";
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
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return Response.json({ ok: false, error: "METHOD_NOT_ALLOWED" }, {
    status: 405, headers: { ...corsHeaders, "Allow": "POST, OPTIONS", "Cache-Control": "no-store" },
  });

  // ── FULL auth access gate ─────────────────────────────────────────────────────
  const authResult = await requireFullAuthAccess(req);
  if (!authResult.ok) return deniedResponse();
  const user = { id: authResult.userId! };

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  const admin = createClient(supabaseUrl, serviceKey);

  // ── Fetch Telegram bot config ───────────────────────────────────────────────
  const { data: channelCfg, error: cfgErr } = await admin
    .from("social_channel_configs")
    .select("bot_username, is_active")
    .eq("channel", "telegram")
    .maybeSingle();

  if (cfgErr) return json({ ok: false, error: "خطا در خواندن تنظیمات" }, 500);
  if (!channelCfg?.is_active) return json({ ok: false, error: "اتصال تلگرام در حال حاضر غیرفعال است" }, 403);

  const botUsername = (channelCfg.bot_username ?? "").trim().replace(/^@/, "");
  if (!/^[a-zA-Z0-9_]{3,32}$/.test(botUsername)) {
    return json({ ok: false, error: "bot_username نامعتبر است" }, 500);
  }

  const now = new Date();

  // Reuse an existing valid unused token to avoid proliferation
  const { data: existing, error: selErr } = await admin
    .from("telegram_link_tokens")
    .select("token, expires_at")
    .eq("user_id", user.id)
    .eq("used", false)
    .gt("expires_at", now.toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (selErr) return json({ ok: false, error: "خطا در بررسی توکن" }, 500);

  let token: string;
  let expiresAt: string;

  if (existing) {
    token = existing.token;
    expiresAt = existing.expires_at;
  } else {
    // Generate a cryptographically random 32-hex-char token (16 bytes of entropy)
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    token = Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("");
    // Token expires in 10 minutes — short-lived to limit exposure window
    expiresAt = new Date(now.getTime() + 10 * 60 * 1000).toISOString();

    const { error: insertErr } = await admin.from("telegram_link_tokens").insert({
      token,
      user_id: user.id,
      expires_at: expiresAt,
    });
    if (insertErr) return json({ ok: false, error: "خطا در تولید توکن" }, 500);
  }

  const url = telegramConnectUrl(botUsername, token);
  if (!url) return json({ ok: false, error: "لینک اتصال نامعتبر است؛ پس از انقضای آن دوباره تلاش کنید" }, 500);
  return json({ ok: true, url, token, expires_at: expiresAt });
}));
