import { BALE_EXTRA_METHODS, normalizeBaleAdminParams, projectBaleAdminResult, readBoundedJson } from "../_shared/baleBotAdminPolicy.ts";
import { baleWebhookAbsent, runBalePoll } from "../_shared/balePolling.ts";
import { baleBotApiUrl } from "../_shared/baleUrls.ts";
import { allowedOutboundOrigin } from "../_shared/outboundOriginPolicy.ts";
import { telegramBotApiUrl } from "../_shared/telegramUrls.ts";
import { withCors } from "../_shared/cors.ts";
// supabase/functions/messenger-proxy/index.ts
// پراکسی امن برای تلگرام و بله — توکن هرگز به فرانت ارسال نمی‌شود

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { requireFullAuthAccess, deniedResponse } from "../_shared/requireFullAuthAccess.ts";

type Channel = 'telegram' | 'bale';

const ALLOWED_METHODS = new Set([
  'getMe',
  'getWebhookInfo',
  'setWebhook',
  'deleteWebhook',
  'getUpdates',
  'sendMessage',
  'testSupabaseConnection',
]);

const BALE_POLL_METHODS = new Set(['getPollingStatus','setPollingEnabled','runPollingNow']);
function isAal2(header:string):boolean {
  try { const b=header.replace(/^Bearer\s+/i,'').split('.')[1].replace(/-/g,'+').replace(/_/g,'/');return JSON.parse(atob(b.padEnd(Math.ceil(b.length/4)*4,'='))).aal==='aal2'; } catch { return false; }
}

const ALLOWED_WEBHOOK_PATHS: Record<Channel, string> = {
  telegram: '/functions/v1/telegram-webhook',
  bale: '/functions/v1/bale-webhook',
};

const corsHeaders = {
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

function isValidChannel(value: unknown): value is Channel {
  return value === 'telegram' || value === 'bale';
}

function normalizeBotToken(rawToken: string) {
  return rawToken.trim().replace(/^bot/i, '');
}

function trimTrailingSlash(value: string) {
  return value.replace(/\/+$/, '');
}

function safeErrorMessage(error: unknown) {
  if (error instanceof Error) return error.message;
  return String(error);
}

function validateWebhookUrl(channel: Channel, params: any) {
  if (!params || typeof params.url !== 'string') {
    return {
      ok: false as const,
      status: 400,
      description: 'url وبهوک الزامی است',
    };
  }

  let webhookUrl: URL;

  try {
    webhookUrl = new URL(params.url);
  } catch {
    return {
      ok: false as const,
      status: 400,
      description: 'فرمت url وبهوک نامعتبر است',
    };
  }

  const publicApiBaseUrlRaw =
    Deno.env.get('PUBLIC_API_BASE_URL') ?? 'https://api.shahrmeeting.ir';

  let allowedOrigin: string;

  try {
    allowedOrigin = new URL(trimTrailingSlash(publicApiBaseUrlRaw)).origin;
  } catch {
    return {
      ok: false as const,
      status: 500,
      description: 'PUBLIC_API_BASE_URL نامعتبر است',
    };
  }

  const allowedPath = ALLOWED_WEBHOOK_PATHS[channel];

  if (webhookUrl.username || webhookUrl.password || webhookUrl.search || webhookUrl.hash) {
    return { ok: false as const, status: 400, description: "Webhook URL must be a clean endpoint" };
  }
  if (webhookUrl.protocol !== 'https:') {
    return {
      ok: false as const,
      status: 400,
      description: 'آدرس webhook باید https باشد',
    };
  }

  if (webhookUrl.origin !== allowedOrigin) {
    return {
      ok: false as const,
      status: 400,
      description: `دامنه webhook غیرمجاز است. دامنه مجاز: ${allowedOrigin}`,
    };
  }

  const normalizedWebhookPath = trimTrailingSlash(webhookUrl.pathname);
  const normalizedAllowedPath = trimTrailingSlash(allowedPath);

  if (normalizedWebhookPath !== normalizedAllowedPath) {
    return {
      ok: false as const,
      status: 400,
      description: `مسیر webhook غیرمجاز است. مسیر مجاز: ${allowedPath}`,
    };
  }

  return {
    ok: true as const,
  };
}


Deno.serve(withCors(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', {
      status: 200,
      headers: corsHeaders,
    });
  }

  if (req.method !== 'POST') {
    return json({
      ok: false,
      description: 'فقط متد POST مجاز است',
    }, 405);
  }

  try {
    let payload: any;

    try {
      payload = await readBoundedJson(req, 32768);
    } catch {
      return json({
        ok: false,
        description: 'بدنه درخواست JSON معتبر نیست',
      }, 400);
    }

    const { channel, method } = payload ?? {};
    let params = payload?.params;

    if (!isValidChannel(channel)) {
      return json({
        ok: false,
        description: 'channel نامعتبر است',
      }, 400);
    }

    if (typeof method !== 'string' || (!ALLOWED_METHODS.has(method) && !(channel === 'bale' && (BALE_EXTRA_METHODS.has(method) || BALE_POLL_METHODS.has(method))))) {
      return json({
        ok: false,
        description: 'method مجاز نیست',
      }, 400);
    }

    if (params !== undefined) {
      let paramsSize = 0;

      try {
        paramsSize = JSON.stringify(params).length;
      } catch {
        return json({
          ok: false,
          description: 'params قابل تبدیل به JSON نیست',
        }, 400);
      }

      if (paramsSize > 10000) {
        return json({
          ok: false,
          description: 'حجم params زیاد است',
        }, 400);
      }
    }

    if (channel === "bale" && method !== "testSupabaseConnection" && !BALE_POLL_METHODS.has(method)) {
      const safe = normalizeBaleAdminParams(method, params);
      if (!safe) return json({ok:false, description:"پارامترهای درخواست بله معتبر نیستند."},400);
      params = safe;
    }

    const authResult = await requireFullAuthAccess(req);
    if (!authResult.ok) return deniedResponse();
    const user = { id: authResult.userId! };

    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const supabaseServiceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!supabaseUrl || !supabaseServiceRoleKey) {
      return json({
        ok: false,
        description: 'متغیرهای محیطی Supabase کامل تنظیم نشده‌اند',
      }, 500);
    }

    const admin = createClient(supabaseUrl, supabaseServiceRoleKey);

    const { data: profile, error: profileErr } = await admin
      .from('profiles')
      .select('is_admin')
      .eq('user_id', user.id)
      .maybeSingle();

    if (profileErr) {
      return json({
        ok: false,
        description: 'خطا در بررسی نقش',
      }, 500);
    }

    if (!profile || profile.is_admin !== true) {
      return json({
        ok: false,
        description: 'دسترسی فقط برای ادمین',
      }, 403);
    }

    if (channel === "bale" && BALE_POLL_METHODS.has(method)) {
      if (!authResult.userClient) return deniedResponse();
      const role = await authResult.userClient.rpc("is_current_security_admin");
      if (role.error || role.data !== true) return deniedResponse();
      if (!params || typeof params !== "object" || Array.isArray(params) ||
        Object.keys(params).some(k => !(method==="setPollingEnabled"?["enabled"]:[]).includes(k)) ||
        (method==="setPollingEnabled" && typeof params.enabled!=="boolean")) return json({ok:false,description:"درخواست دریافت مستقیم نامعتبر است."},400);
      if (method !== "getPollingStatus") {
        const verified = await authResult.userClient.auth.getUser();
        if (verified.error || verified.data.user?.id!==user.id || !isAal2(req.headers.get("Authorization")||"")) return json({ok:false,description:"برای تغییر یا اجرای دریافت مستقیم، نشست احراز هویت دومرحله‌ای لازم است.",code:"MFA_REQUIRED"},403);
      }
      const gatewayReady=Deno.env.get("BALE_VERIFIED_GATEWAY")==="true";
      const current=await admin.rpc("spark_bale_poll_config_service",{p_action:"status"});
      if(current.error||!current.data)return json({ok:false,description:"ذخیره‌سازی وضعیت دریافت مستقیم هنوز آماده نیست."},503);
      if(method==="getPollingStatus")return json({ok:true,result:{...current.data,gateway_ready:gatewayReady}});
      if(method==="runPollingNow"){
        if(current.data.enabled!==true)return json({ok:false,description:"دریافت مستقیم غیرفعال است."},409);
        const result=await runBalePoll(admin,gatewayReady);
        return json({ok:true,result});
      }
      if(params.enabled===true){
        if(gatewayReady)return json({ok:false,description:"درگاه امن وب‌هوک فعال است؛ دریافت مستقیم قابل فعال‌سازی نیست."},409);
        // Read token after obtaining the revision: a later token change invalidates enable.
        const config=await admin.from("social_channel_configs").select("bot_token,is_active").eq("channel","bale").maybeSingle();
        if(config.error||config.data?.is_active!==true||!baleBotApiUrl(config.data?.bot_token,"getWebhookInfo"))return json({ok:false,description:"ابتدا بازوی فعال و توکن معتبر را ذخیره کنید."},400);
        const absent=await baleWebhookAbsent(config.data.bot_token);
        if(absent!==true)return json({ok:false,description:absent===false?"وب‌هوک ثبت شده است. دریافت مستقیم فعال نمی‌شود و نشانی وب‌هوک تغییری نمی‌کند.":"وضعیت وب‌هوک از بله قابل تأیید نیست."},409);
      }
      const changed=await admin.rpc("spark_bale_poll_config_service",{p_action:params.enabled?"enable":"disable",p_actor:user.id,p_revision:current.data.revision});
      if(changed.error||!changed.data)return json({ok:false,description:"تنظیمات بازو هم‌زمان تغییر کرد یا ذخیره ممکن نشد. دوباره وضعیت را بخوانید."},409);
      return json({ok:true,result:{...changed.data,gateway_ready:gatewayReady}});
    }

    // Existing diagnostic getUpdates and webhook registration never compete with the poll worker.
    if(channel==="bale"&&(method==="getUpdates"||method==="setWebhook")){
      const poll=await admin.rpc("spark_bale_poll_config_service",{p_action:"status"});
      if(poll.error||!poll.data)return json({ok:false,description:"وضعیت دریافت مستقیم قابل تأیید نیست."},503);
      if(poll.data.enabled===true||poll.data.busy===true)return json({ok:false,description:"دریافت مستقیم خودکار فعال است؛ برای جلوگیری از چند مصرف‌کننده، این عملیات مسدود است."},409);
    }

    const { data: cfg, error: cfgErr } = await admin
      .from('social_channel_configs')
      .select('bot_token, ext_supabase_url, ext_supabase_service_key, webhook_secret, webhook_url')
      .eq('channel', channel)
      .maybeSingle();

    if (cfgErr) {
      return json({
        ok: false,
        description: 'خطا در خواندن تنظیمات',
      }, 500);
    }

    if (!cfg && method !== 'testSupabaseConnection') {
      return json({
        ok: false,
        description: 'تنظیمات این کانال پیدا نشد',
      }, 400);
    }

    if (method === 'setWebhook') {
      const validation = validateWebhookUrl(channel, params);

      if (!validation.ok) {
        return json({
          ok: false,
          description: validation.description,
        }, validation.status);
      }
      const secret = (channel === "telegram" ? Deno.env.get("TELEGRAM_WEBHOOK_SECRET") || cfg?.webhook_secret : cfg?.webhook_secret)?.trim();
      if (!secret) return json({ ok: false, description: "WEBHOOK_SECRET_REQUIRED" }, 400);
      // Bale documents only the URL parameter, not Telegram's secret-token header.
      if (channel === "bale") {
        if (Deno.env.get("BALE_VERIFIED_GATEWAY") !== "true") {
          return json({ ok: false, description: "درگاه احرازشده دریافت پیام بله روی سرور آماده نیست.", code: "BALE_GATEWAY_REQUIRED" }, 503);
        }
        if (typeof cfg?.webhook_url !== "string" || trimTrailingSlash(cfg.webhook_url.trim()) !== trimTrailingSlash(params.url.trim())) return json({ok:false,description:"ابتدا نشانی مجاز وب‌هوک را در تنظیمات ذخیره کنید."},400);
        const callback = new URL(params.url);
        callback.pathname = ALLOWED_WEBHOOK_PATHS.bale;
        params = { url: callback.toString() };
      } else {
        params = { ...params, secret_token: secret };
      }
    }

    if (method === 'testSupabaseConnection') {
      const extUrl = cfg?.ext_supabase_url?.trim();
      const extKey = cfg?.ext_supabase_service_key?.trim();

      if (!extUrl || !extKey) {
        return json({
          ok: false,
          description: 'Supabase URL یا Service Role Key ذخیره نشده است. ابتدا تنظیمات را ذخیره کنید.',
        }, 400);
      }

      let parsedUrl: URL;

      try {
        parsedUrl = new URL(extUrl);
      } catch {
        return json({
          ok: false,
          description: 'فرمت Supabase URL نامعتبر است.',
        }, 400);
      }

      const isInternalApiGateway =
        parsedUrl.protocol === 'http:' &&
        parsedUrl.hostname === 'api-gw' &&
        parsedUrl.port === '8000';

      try {
        // Preserve the explicitly named internal legacy gateway only until the
        // separately coordinated internal TLS migration; no other HTTP target.
        if (isInternalApiGateway) {
          if (parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash || parsedUrl.pathname !== "/") throw new Error("INVALID_INTERNAL_ENDPOINT");
        } else {
          parsedUrl = allowedOutboundOrigin(extUrl, Deno.env.get("SPARK_EXTERNAL_SUPABASE_ORIGINS") || "");
        }
      } catch {
        return json({ ok: false, description: 'مقصد Supabase در فهرست مجاز امنیتی نیست.' }, 400);
      }

      const healthUrl = new URL('/rest/v1/', parsedUrl.origin).toString();


      let upstreamResponse: Response;

      try {
        upstreamResponse = await fetch(healthUrl, {
          method: 'GET',
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
          headers: {
            apikey: extKey,
            Authorization: `Bearer ${extKey}`,
          },
        });
      } catch (error) {
        return json({
          ok: false,
          description: 'اتصال به Supabase برقرار نشد.',
        }, 400);
      }

      // Status alone is sufficient for a connectivity check; never forward a
      // remote response body to an administrator/browser.
      await upstreamResponse.body?.cancel().catch(() => undefined);

      if (!upstreamResponse.ok) {
        return json({
          ok: false,
          description: 'Supabase پاسخ موفق برنگرداند.',
          status: upstreamResponse.status,
 
        }, 400);
      }

      return json({
        ok: true,
        description: 'اتصال به Supabase با موفقیت برقرار شد.',
        status: upstreamResponse.status,
      });
    }

    const token = cfg?.bot_token ? normalizeBotToken(cfg.bot_token) : '';

    if (!token) {
      return json({
        ok: false,
        description: 'توکن بات تنظیم نشده است. ابتدا توکن را ذخیره کنید.',
      }, 400);
    }

    const upstreamUrl = channel === 'telegram'
      ? telegramBotApiUrl(cfg?.bot_token, method)
      : baleBotApiUrl(cfg?.bot_token, method);
    if (!upstreamUrl) return json({ ok: false, description: 'توکن بات نامعتبر است' }, 400);

    const hasBody =
      params &&
      typeof params === 'object' &&
      Object.keys(params).length > 0;

    let upstream: Response;

    try {
      upstream = await fetch(upstreamUrl, {
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        method: hasBody ? 'POST' : 'GET',
        headers: hasBody
          ? {
              'Content-Type': 'application/json',
            }
          : undefined,
        body: hasBody ? JSON.stringify(params) : undefined,
      });
    } catch (e) {
      console.error('messenger upstream fetch error:', {
        channel,
        method,
        error: "UPSTREAM_FETCH_FAILED",
      });

      return json({
        ok: false,
        description: 'خطای شبکه در اتصال به API پیام‌رسان',
      }, 502);
    }

    if (channel === "bale") {
      let response: unknown;
      try { response = await readBoundedJson(upstream, 262144); }
      catch { return json({ok:false, description:"پاسخ معتبر از API بله دریافت نشد.",upstream_status:upstream.status},502); }
      const result = response as {ok?:boolean; result?:unknown; error_code?:number} | null;
      if (!upstream.ok || result?.ok !== true) {
        const status = Number.isSafeInteger(result?.error_code) ? result?.error_code : upstream.status;
        const description = status===401 ? "توکن بازو نامعتبر است." : status===429 ? "محدودیت درخواست بله؛ بعداً تلاش کنید." : status===403 ? "بله اجازه انجام این عملیات را نمی‌دهد." : status===404 || status===501 ? "این متد در نسخه فعلی API بازو در دسترس نیست." : status===409 && method==="getUpdates" ? "وب‌هوک فعال است؛ دریافت مستقیم آپدیت در دسترس نیست." : "درخواست در API بله پذیرفته نشد. پارامترها و مجوز بازو را بررسی کنید.";
        return json({ok:false,description,upstream_status:status},502);
      }
      if (method === "getWebhookInfo") {
        const info = result.result as {url?:unknown; pending_update_count?:unknown} | null;
        if (!info || typeof info.url !== "string") return json({ok:false,description:"پاسخ وضعیت وب‌هوک معتبر نیست."},502);
        const registered = Boolean(info.url);
        const validation = registered ? validateWebhookUrl("bale",{url:info.url}) : null;
        // Never return arbitrary provider URLs (including credential-containing paths).
        const matches = validation?.ok === true;
        let expectedUrl = "";
        try {
          const base = new URL(Deno.env.get("PUBLIC_API_BASE_URL") ?? "https://api.shahrmeeting.ir");
          if (base.protocol === "https:" && !base.username && !base.password) expectedUrl = base.origin + ALLOWED_WEBHOOK_PATHS.bale;
        } catch { /* configuration invalid */ }
        return json({ok:true,result:{url:matches ? new URL(info.url).origin+ALLOWED_WEBHOOK_PATHS.bale : "",registered,matches_config:matches,expected_url:expectedUrl,gateway_ready:Deno.env.get("BALE_VERIFIED_GATEWAY")==="true",pending_update_count:typeof info.pending_update_count==="number"&&Number.isSafeInteger(info.pending_update_count)?info.pending_update_count:null}});
      }
      const projected = projectBaleAdminResult(method,result.result);
      if (projected === null) return json({ok:false,description:"ساختار پاسخ API بله پشتیبانی نمی‌شود."},502);
      return json({ok:true,result:projected});
    }

    const text = await upstream.text();

    let upstreamData: unknown;

    try {
      upstreamData = text ? JSON.parse(text) : null;
    } catch {
      upstreamData = {
        ok: false,
        description: text.slice(0, 500),
      };
    }

    if (method === "setWebhook" || method === "getWebhookInfo") {
      const value = upstreamData as { ok?: boolean; result?: unknown } | null;
      if (!upstream.ok || value?.ok !== true) {
        return json({ ok: false, description: "WEBHOOK_PROVIDER_FAILED", upstream_status: upstream.status }, 502);
      }
      if (method === "setWebhook") return json({ ok: true, result: value.result === true }, 200);
      const result = value.result;
      if (result && typeof result === "object" && !Array.isArray(result)) {
        const info = result as Record<string, unknown>;
        let safeUrl = "";
        if (typeof info.url === "string" && info.url) {
          try { const url = new URL(info.url); safeUrl = url.origin + url.pathname; } catch { /* omit invalid URL */ }
        }
        return json({ ok: true, result: { url: safeUrl, pending_update_count: info.pending_update_count,
          last_error_date: info.last_error_date, has_custom_certificate: info.has_custom_certificate } });
      }
      return json({ ok: false, description: "WEBHOOK_INFO_INVALID" }, 502);
    }
    if (channel === 'telegram' && (!upstream.ok || !upstreamData ||
        typeof upstreamData !== 'object' || (upstreamData as { ok?: boolean }).ok !== true)) {
      return json({ ok: false, description: 'خطا از API تلگرام', upstream_status: upstream.status }, 502);
    }
    if (!upstream.ok) {
      return json({
        ok: false,
        description: 'خطا از API پیام‌رسان',
        upstream_status: upstream.status,
        upstream_response: upstreamData,
      }, 502);
    }

    return json(upstreamData, 200);
  } catch (e) {
    console.error('messenger-proxy error');

    return json({
      ok: false,
      description: 'خطای داخلی پراکسی',
    }, 500);
  }
}));
