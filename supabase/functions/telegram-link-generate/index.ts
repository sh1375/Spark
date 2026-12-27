import { telegramConnectUrl } from "../_shared/telegramUrls.ts";
import { withCors } from "../_shared/cors.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { requireFullAuthAccess, deniedResponse } from "../_shared/requireFullAuthAccess.ts";

const corsHeaders = {
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return Response.json({ ok: false, error: "METHOD_NOT_ALLOWED" }, {
    status: 405, headers: { ...corsHeaders, "Allow": "POST, OPTIONS", "Cache-Control": "no-store" },
  });

  // ── FULL auth access gate ─────────────────────────────────────────────────────
  const authResult = await requireFullAuthAccess(req);
  if (!authResult.ok || !authResult.userClient || !authResult.userId) return deniedResponse();

  // The caller's database identity owns issuance. No bot credential or
  // service-role business query is needed for this operation.
  const { data: result, error } = await authResult.userClient.rpc("issue_my_telegram_link_v1");
  if (error || result?.ok !== true) {
    const disabled = !error && result?.code === "TELEGRAM_DISABLED";
    const forbidden = error?.code === "42501";
    return json({ ok: false, error: disabled ? "اتصال تلگرام در حال حاضر غیرفعال است"
      : forbidden ? "دسترسی مجاز نیست" : "خطا در تولید لینک اتصال" }, disabled || forbidden ? 403 : 503);
  }
  const botUsername = result.bot_username;
  const token = result.token;
  const expiresAt = result.expires_at;
  const url = telegramConnectUrl(botUsername, token);
  if (!url) return json({ ok: false, error: "لینک اتصال نامعتبر است؛ پس از انقضای آن دوباره تلاش کنید" }, 500);
  return json({ ok: true, url, token, expires_at: expiresAt });
}));
