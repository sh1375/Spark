import { telegramBotApiUrl } from "../_shared/telegramUrls.ts";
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

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const commaIdx = dataUrl.indexOf(",");
  if (commaIdx === -1) throw new Error("invalid data URL");
  const base64 = dataUrl.slice(commaIdx + 1);
  const binaryStr = atob(base64);
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  return bytes;
}

Deno.serve(withCors(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return json({ ok: false, error: "Method not allowed" }, 405);

  // ── FULL auth access gate ─────────────────────────────────────────────────────
  const authResult = await requireFullAuthAccess(req);
  if (!authResult.ok || !authResult.userId || !authResult.userClient) return deniedResponse();
  const user = { id: authResult.userId };

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  // ── Parse body ────────────────────────────────────────────────────────────────
  let body: { meetingId?: unknown; imageData?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ ok: false, error: "بدنه درخواست نامعتبر" }, 400);
  }

  const { meetingId, imageData } = body;
  if (!meetingId || typeof meetingId !== "string") {
    return json({ ok: false, error: "meetingId لازم است" }, 400);
  }
  if (!imageData || typeof imageData !== "string") {
    return json({ ok: false, error: "imageData لازم است" }, 400);
  }
  if (!imageData.startsWith("data:image/")) {
    return json({ ok: false, error: "فرمت تصویر نامعتبر است" }, 400);
  }

  // Use the same caller-scoped meeting access as the authenticated application.
  // Never read a caller-selected meeting with the service-role client.
  const { data: meeting, error: meetingErr } = await authResult.userClient
    .from("meetings")
    .select("subject, priority, status_type")
    .eq("id", meetingId)
    .maybeSingle();

  if (meetingErr || !meeting) {
    return json({ ok: false, error: "دسترسی به جلسه مجاز نیست" }, 403);
  }
  // Match the meeting card's existing requested-only dispatch condition.
  if ((meeting.status_type || "requested") !== "requested") {
    return json({ ok: false, error: "فقط جلسات در وضعیت درخواست شده قابل ارسال به مدیر هستند" }, 409);
  }

  const admin = createClient(supabaseUrl, serviceKey);

  // ── Read user's Telegram credentials server-side (never returned to browser) ──
  const { data: profile, error: profileErr } = await admin
    .from("profiles")
    .select("telegram_token, telegram_chat_id")
    .eq("user_id", user.id)
    .maybeSingle();

  if (profileErr || !profile) {
    return json({ ok: false, error: "خطا در دریافت اطلاعات پروفایل" }, 500);
  }
  if (!profile.telegram_token || !profile.telegram_chat_id) {
    return json({
      ok: false,
      error: "لطفا ابتدا توکن و شناسه چت تلگرام را در پروفایل خود تنظیم کنید",
    }, 400);
  }

  // ── Build Telegram request server-side ────────────────────────────────────────
  const upstreamUrl = telegramBotApiUrl(profile.telegram_token, "sendPhoto");
  if (!upstreamUrl) return json({ ok: false, error: "توکن بات تلگرام نامعتبر است" }, 400);

  const caption =
    `درخواست جلسه جدید\n\nموضوع: ${meeting.subject}\nاولویت: ${
      meeting.priority === "high" ? "🔴 بالا" :
      meeting.priority === "medium" ? "🟡 متوسط" :
      "🟢 پایین"
    }\nشناسه جلسه: ${meetingId}`;

  const replyMarkup = JSON.stringify({
    inline_keyboard: [
      [
        { text: "✅ تایید", callback_data: `approve_${meetingId}` },
        { text: "❌ رد", callback_data: `reject_${meetingId}` },
      ],
      [
        { text: "🔴 اولویت بالا", callback_data: `priority_high_${meetingId}` },
        { text: "🟡 اولویت متوسط", callback_data: `priority_medium_${meetingId}` },
        { text: "🟢 اولویت پایین", callback_data: `priority_low_${meetingId}` },
      ],
    ],
  });

  let photoBytes: Uint8Array;
  try {
    photoBytes = dataUrlToBytes(imageData);
  } catch {
    return json({ ok: false, error: "تبدیل تصویر ناموفق بود" }, 400);
  }

  const formData = new FormData();
  formData.append("chat_id", profile.telegram_chat_id);
  formData.append("photo", new Blob([photoBytes], { type: "image/png" }), "meeting.png");
  formData.append("caption", caption);
  formData.append("reply_markup", replyMarkup);

  // ── Call Telegram API from server (token never leaves this function) ──────────
  try {
    const res = await fetch(
      upstreamUrl,
      { method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000), body: formData },
    );
    const result = await res.json().catch(() => ({}));
    if (!res.ok || result?.ok !== true) {
      console.error("[telegram-send-photo] Telegram API failure", { status: res.status });
      return json({ ok: false, error: "خطا در ارسال به تلگرام" }, 502);
    }
    return json({ ok: true, message: "درخواست با موفقیت به تلگرام ارسال شد" });
  } catch {
    console.error("[telegram-send-photo] network request failed");
    return json({ ok: false, error: "خطای شبکه هنگام ارسال به تلگرام" }, 502);
  }
}));
