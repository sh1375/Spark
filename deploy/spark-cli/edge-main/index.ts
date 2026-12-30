// Spark offline-safe Supabase Edge Runtime main router.
//
// Supabase's upstream Docker router imports jsr:@panva/jose@6 at module load
// time. In restricted/air-gapped deployments that import can prevent the main
// worker from booting before any Spark Edge Function is reached. Spark runs the
// self-hosted functions service with FUNCTIONS_VERIFY_JWT=false and performs
// authorization inside the individual functions / application flow, so this
// router preserves the upstream routing behavior for that mode without any
// network-loaded dependency.
//
// Security invariant: if VERIFY_JWT is enabled, this router fails closed rather
// than silently bypassing JWT verification. Use the official Supabase router (or
// a locally vendored verifier) for deployments that require router-level JWT
// verification.

console.log("Spark offline-safe main function started");

// Preserve the offline-safe routing and handle the new runtime error classes
// without exposing exception details or broadening the authentication policy.
function runtimeErrorKind(error: unknown, name: string): boolean {
  const ctor = (Deno.errors as unknown as Record<string, unknown>)[name];
  return typeof ctor === "function" && error instanceof (ctor as typeof Error);
}
function workerFailure(error: unknown): { code: string; status: number } {
  if (runtimeErrorKind(error, "WorkerResourceExhausted")) return { code: "WORKER_RESOURCE_LIMIT", status: 546 };
  if (runtimeErrorKind(error, "WorkerRequestIdleTimeout")) return { code: "IDLE_TIMEOUT", status: 504 };
  if (runtimeErrorKind(error, "InvalidWorkerCreation")) return { code: "BOOT_ERROR", status: 503 };
  if (runtimeErrorKind(error, "WorkerUnavailable")) return { code: "WORKER_UNAVAILABLE", status: 503 };
  if (runtimeErrorKind(error, "WorkerReclaimed")) return { code: "WORKER_RECLAIMED", status: 503 };
  if (runtimeErrorKind(error, "WorkerRequestCancelled")) return { code: "WORKER_REQUEST_CANCELLED", status: 503 };
  return { code: "EDGE_FUNCTION_ERROR", status: 500 };
}

const VERIFY_JWT = Deno.env.get("VERIFY_JWT") === "true";

// SPARK_WORKER_ENV_SCOPE_BEGIN
const workerEnvScope: Readonly<Record<string, readonly string[]>> = {
  "admin-delete-user":["SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "admin-retire-user":["SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "admin-user-lifecycle":["SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "admin-users":["IMPORT_PHONE_ACTIVATION_READY","PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "auth-health-check":["BALE_BOT_TOKEN","PHONE_LOGIN_ALLOWED_ORIGINS","SMTP_HOST","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "auth-send-sms-hook":["PHONE_RATE_LIMIT_PEPPER","SEND_SMS_HOOK_SECRET","SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "avatar-upload":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "backup-data":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "bank-sso-admin":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_BANK_SSO_ADMIN_KEY","SPARK_NATIVE_AUTH_CA_B64","SPARK_NATIVE_AUTH_TLS_REQUIRED","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "bale-link-generate":["BALE_VERIFIED_GATEWAY","PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "bale-safir-admin":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_SCANNER_CA_B64","SPARK_SCANNER_HOST","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "bale-webhook":["BALE_BOT_TOKEN","BALE_VERIFIED_GATEWAY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "bulk-sync-profile-phones":["SUPABASE_ANON_KEY","SUPABASE_INTERNAL_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "change-user-phone":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_INTERNAL_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "chat-attachment-upload":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_SCANNER_CA_B64","SPARK_SCANNER_HOST","SPARK_TRUST_ATTACHMENT_IP","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "check-auth-env-secrets":["PHONE_LOGIN_ALLOWED_ORIGINS","PHONE_PASSWORD_RESET_SECRET","PHONE_RATE_LIMIT_PEPPER","PUBLIC_API_BASE_URL","SEND_SMS_HOOK_SECRET","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "check-phone-password-reset-runtime":["SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "complete-phone-password-reset":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ACCOUNT_DB_URL","SPARK_ALLOWED_ORIGINS","SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN","SPARK_NATIVE_PASSWORD_CODE_CLIENT","SPARK_NATIVE_PASSWORD_CODE_ENABLED","SPARK_NATIVE_PASSWORD_CODE_KEY","SPARK_NATIVE_PASSWORD_CODE_REDIRECT","SPARK_SCOPED_DB_CA_B64","SPARK_SCOPED_DB_HOST","SPARK_SCOPED_DB_REQUIRED","SUPABASE_DB_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "csp-report":["SUPABASE_ANON_KEY","SUPABASE_URL"],
  "custom-mfa":["MFA_PEPPER","PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "delegate-meeting":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "external-call-alert-worker":["SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "external-call-inbound":["EXTERNAL_CALL_INBOUND_JOIN_ORIGIN","EXTERNAL_CALL_INBOUND_SECRET","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "management-dashboard":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "meeting-notification-worker":["SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "messenger-proxy":["BALE_VERIFIED_GATEWAY","PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_EXTERNAL_SUPABASE_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL","TELEGRAM_WEBHOOK_SECRET"],
  "minutes-attachment-cleanup":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "minutes-attachment-upload":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_SCANNER_CA_B64","SPARK_SCANNER_HOST","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "native-account-flow":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ACCOUNT_DB_URL","SPARK_ALLOWED_ORIGINS","SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN","SPARK_NATIVE_PASSWORD_CODE_CLIENT","SPARK_NATIVE_PASSWORD_CODE_ENABLED","SPARK_NATIVE_PASSWORD_CODE_KEY","SPARK_NATIVE_PASSWORD_CODE_REDIRECT","SPARK_SCOPED_DB_CA_B64","SPARK_SCOPED_DB_HOST","SPARK_SCOPED_DB_REQUIRED","SUPABASE_DB_URL"],
  "note-reminder-worker":["SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "password-login":["SPARK_NATIVE_AUTH_CA_B64","SPARK_NATIVE_AUTH_TLS_REQUIRED","SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN","SPARK_NATIVE_PASSWORD_CODE_CLIENT","SPARK_NATIVE_PASSWORD_CODE_ENABLED","SPARK_NATIVE_PASSWORD_CODE_KEY","SPARK_NATIVE_PASSWORD_CODE_REDIRECT","SPARK_PASSWORD_DB_URL","SPARK_SCOPED_DB_CA_B64","SPARK_SCOPED_DB_HOST","SPARK_SCOPED_DB_REQUIRED","SUPABASE_ANON_KEY","SUPABASE_DB_URL","SUPABASE_PUBLISHABLE_KEYS","SUPABASE_URL"],
  "phone-orphan-repair":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_INTERNAL_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "portal-asset-upload":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "process-decision-due-overdue":["DECISION_DUE_CRON_SECRET","PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "process-minutes-reminders":["MINUTES_REMINDER_CRON_SECRET","PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "process-notification-outbox":["BALE_VERIFIED_GATEWAY","NOTIFICATION_OUTBOX_CRON_SECRET","PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "pwa-push-config":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "pwa-push-worker":["SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "rahyab-sms":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "request-phone-login-otp-v2":["SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN","SPARK_NATIVE_PASSWORD_CODE_CLIENT","SPARK_NATIVE_PASSWORD_CODE_ENABLED","SPARK_NATIVE_PASSWORD_CODE_KEY","SPARK_NATIVE_PASSWORD_CODE_REDIRECT","SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_INTERNAL_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "request-phone-login-otp":["SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "request-phone-password-reset-otp":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ACCOUNT_DB_URL","SPARK_ALLOWED_ORIGINS","SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN","SPARK_NATIVE_PASSWORD_CODE_CLIENT","SPARK_NATIVE_PASSWORD_CODE_ENABLED","SPARK_NATIVE_PASSWORD_CODE_KEY","SPARK_NATIVE_PASSWORD_CODE_REDIRECT","SPARK_SCOPED_DB_CA_B64","SPARK_SCOPED_DB_HOST","SPARK_SCOPED_DB_REQUIRED","SUPABASE_DB_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "request-public-registration-otp":["REGISTRATION_PHONE_OTP_SECRET","SPARK_ACCOUNT_DB_URL","SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN","SPARK_NATIVE_PASSWORD_CODE_CLIENT","SPARK_NATIVE_PASSWORD_CODE_ENABLED","SPARK_NATIVE_PASSWORD_CODE_KEY","SPARK_NATIVE_PASSWORD_CODE_REDIRECT","SPARK_SCOPED_DB_CA_B64","SPARK_SCOPED_DB_HOST","SPARK_SCOPED_DB_REQUIRED","SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_DB_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "restore-backup":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "scheduler-dispatch":["DAILY_REPORT_CRON_SECRET","DECISION_DUE_CRON_SECRET","MINUTES_REMINDER_CRON_SECRET","NOTIFICATION_OUTBOX_CRON_SECRET","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "send-bale-message":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "send-daily-meetings":["CRON_SECRET","DAILY_REPORT_CRON_SECRET","PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "send-sms":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "session-management":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "spark-ai":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_OFFLINE_AI_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "spark-health":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_URL"],
  "start-external-call":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "sync-profile-phone-to-auth":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_INTERNAL_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "task-attachment-upload":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_SCANNER_CA_B64","SPARK_SCANNER_HOST","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "telegram-link-generate":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "telegram-send-photo":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "telegram-webhook":["SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL","TELEGRAM_WEBHOOK_SECRET"],
  "unified-recovery":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ALLOWED_ORIGINS","SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN","SPARK_NATIVE_PASSWORD_CODE_CLIENT","SPARK_NATIVE_PASSWORD_CODE_ENABLED","SPARK_NATIVE_PASSWORD_CODE_KEY","SPARK_NATIVE_PASSWORD_CODE_REDIRECT","SPARK_SMS_ALLOWED_ORIGINS","SUPABASE_ANON_KEY","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "username-login":["SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "verify-phone-login-otp-v2":["ANON_KEY","SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN","SPARK_NATIVE_PASSWORD_CODE_CLIENT","SPARK_NATIVE_PASSWORD_CODE_ENABLED","SPARK_NATIVE_PASSWORD_CODE_KEY","SPARK_NATIVE_PASSWORD_CODE_REDIRECT","SPARK_SCOPED_DB_CA_B64","SPARK_SCOPED_DB_HOST","SPARK_SCOPED_DB_REQUIRED","SPARK_SMS_HANDOFF_DB_URL","SUPABASE_ANON_KEY","SUPABASE_DB_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "verify-phone-login-otp":["SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "verify-phone-password-reset-otp":["PHONE_LOGIN_ALLOWED_ORIGINS","PUBLIC_API_BASE_URL","SPARK_ACCOUNT_DB_URL","SPARK_ALLOWED_ORIGINS","SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN","SPARK_NATIVE_PASSWORD_CODE_CLIENT","SPARK_NATIVE_PASSWORD_CODE_ENABLED","SPARK_NATIVE_PASSWORD_CODE_KEY","SPARK_NATIVE_PASSWORD_CODE_REDIRECT","SPARK_SCOPED_DB_CA_B64","SPARK_SCOPED_DB_HOST","SPARK_SCOPED_DB_REQUIRED","SUPABASE_DB_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
  "verify-public-registration-otp":["REGISTRATION_PHONE_OTP_SECRET","SPARK_ACCOUNT_DB_URL","SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN","SPARK_NATIVE_PASSWORD_CODE_CLIENT","SPARK_NATIVE_PASSWORD_CODE_ENABLED","SPARK_NATIVE_PASSWORD_CODE_KEY","SPARK_NATIVE_PASSWORD_CODE_REDIRECT","SPARK_SCOPED_DB_CA_B64","SPARK_SCOPED_DB_HOST","SPARK_SCOPED_DB_REQUIRED","SUPABASE_ANON_KEY","SUPABASE_DB_URL","SUPABASE_SERVICE_ROLE_KEY","SUPABASE_URL"],
};
// SPARK_WORKER_ENV_SCOPE_END

let browserOrigins = "";
try {
  browserOrigins = Deno.readTextFileSync("/home/deno/functions/main/browser-origins").trim();
} catch (error) {
  if (!(error instanceof Deno.errors.NotFound)) throw error;
}

async function routeRequest(req: Request): Promise<Response> {
  if (req.method !== "OPTIONS" && VERIFY_JWT) {
    console.error(
      "VERIFY_JWT=true is not supported by the Spark offline-safe main router; refusing request",
    );
    return new Response(
      JSON.stringify({ msg: "Router-level JWT verification is unavailable in offline-safe mode" }),
      {
        status: 503,
        headers: { "Content-Type": "application/json" },
      },
    );
  }

  const url = new URL(req.url);
  // Nginx can strip /functions/v1/, while a direct gateway/cron request can
  // retain it. Both routes must resolve the same deployed function directory.
  const pathParts = url.pathname.split("/").filter(Boolean);
  const serviceName = pathParts[0] === 'functions' && pathParts[1] === 'v1'
    ? pathParts[2] : pathParts[0];

  if (!serviceName) {
    return new Response(JSON.stringify({ msg: "missing function name in request" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  if (!/^[a-zA-Z0-9_-]+$/.test(serviceName)) {
    return new Response(JSON.stringify({ msg: 'invalid function name' }), {
      status: 400, headers: { 'Content-Type': 'application/json' },
    });
  }

  if (!Object.hasOwn(workerEnvScope, serviceName)) {
    return new Response(JSON.stringify({msg:"unknown function"}),{status:404,headers:{"Content-Type":"application/json","Cache-Control":"no-store"}});
  }
  // Edge workers expose only their implemented HTTP methods. OPTIONS remains
  // delegated to each worker for its own preflight and authentication policy.
  const allowedMethods = serviceName === "spark-health" ? ["GET", "OPTIONS"]
    : serviceName === "auth-health-check" || serviceName === "pwa-push-config" ? ["GET", "POST", "OPTIONS"]
    : serviceName === "admin-users" ? ["POST", "PUT", "OPTIONS"]
    : ["POST", "OPTIONS"];
  if (!allowedMethods.includes(req.method)) {
    return Response.json({ error: "METHOD_NOT_ALLOWED" }, {
      status: 405,
      headers: { "Allow": allowedMethods.join(", "), "Cache-Control": "no-store" },
    });
  }
  const servicePath = `/home/deno/functions/${serviceName}`;
  console.error(`serving the request with ${servicePath}`);

  const memoryLimitMb = 150;
  const workerTimeoutMs = ["chat-attachment-upload", "task-attachment-upload", "minutes-attachment-upload", "bale-safir-admin"].includes(serviceName) ? 125_000 : 60_000;
  const noModuleCache = false;
  const importMapPath = "/home/deno/functions/deno.jsonc";
  // Each user worker receives only its transitive, source-reviewed settings.
  // Never copy the main router's process environment, DB credentials or JWT keys
  // into a function which does not use them. Unknown functions fail closed.
  const envVars: string[][] = [];
  for (const key of workerEnvScope[serviceName]) {
    // Once scoped DB is required, the legacy superuser DSN never enters any worker.
    if (key === "SUPABASE_DB_URL" && Deno.env.get("SPARK_SCOPED_DB_REQUIRED") === "true") continue;
    const value = key === "SPARK_ALLOWED_ORIGINS" && browserOrigins
      ? browserOrigins : Deno.env.get(key);
    if (value !== undefined) envVars.push([key,value]);
  }
  envVars.push(["SUPABASE_FUNCTION_SLUG",serviceName]);

  try {
    const worker = await EdgeRuntime.userWorkers.create({
      servicePath,
      memoryLimitMb,
      workerTimeoutMs,
      noModuleCache,
      importMapPath,
      envVars,
    });
    // The new runtime tags streaming requests. Keep that tag while dropping
    // the gateway-internal compatibility header rather than exposing it to
    // user functions. Older runtime releases retain the original Request.
    const runtime = EdgeRuntime as unknown as { applySupabaseTag?: (from: Request, to: Request) => void };
    if (typeof runtime.applySupabaseTag === "function") {
      const userReq = new Request(req);
      userReq.headers.delete("sb-api-key");
      runtime.applySupabaseTag(req, userReq);
      return await worker.fetch(userReq);
    }
    return await worker.fetch(req);
  } catch (error) {
    const { code, status } = workerFailure(error);
    const ref = crypto.randomUUID();
    // Log only a stable category and reference, not the exception body.
    console.error("Edge worker error", code, ref);
    const message = status === 503 ? "Service temporarily unavailable" : "Edge function failed";
    const headers = new Headers({
      "Content-Type": "application/json; charset=utf-8",
      "sb-error-code": code,
      "Access-Control-Expose-Headers": "sb-error-code",
      "Vary": "Origin",
    });
    const origin = req.headers.get("Origin");
    if (origin && browserOrigins.split(",").map(value => value.trim()).includes(origin)) {
      headers.set("Access-Control-Allow-Origin", origin);
    }
    return new Response(JSON.stringify({ msg: message, code, message, ref }), { status, headers });
  }
}

// The router serves dynamic APIs only: script resources belong to the separate
// static frontend. Enforce the browser context policy here for every worker,
// including legacy handlers which do not use withCors.
function protectApiResponse(req: Request, response: Response): Response {
  const headers = new Headers(response.headers);
  // The HTTP runtime owns message framing for this newly constructed response.
  // Never forward worker-supplied transport framing or connection-local headers.
  for (const header of ["connection", "keep-alive", "proxy-connection", "transfer-encoding",
    "te", "trailer", "upgrade", "content-length"]) headers.delete(header);
  const mediaType = (headers.get("Content-Type") ?? "").split(";", 1)[0].trim().toLowerCase();
  // API data must never be executable JavaScript, even if a future worker
  // accidentally selects a script MIME type. Keep the error body generic.
  if (/^(?:text|application)\/(?:x-)?(?:javascript|ecmascript|jscript|livescript)(?:[0-9.]*)$/.test(mediaType)) {
    if (response.body) void response.body.cancel().catch(() => undefined);
    return protectApiResponse(req, Response.json({ error: "INVALID_RESPONSE_TYPE" }, { status: 500 }));
  }
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Content-Security-Policy", "default-src 'none'; script-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; sandbox");
  if (req.method !== "OPTIONS") {
    headers.set("Cache-Control", "private, no-store");
    if (req.headers.has("Authorization") || req.headers.has("Cookie")) {
      headers.set("Cross-Origin-Resource-Policy", "same-origin");
    }
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

Deno.serve(async (req: Request) => {
  try {
    return protectApiResponse(req, await routeRequest(req));
  } catch {
    // Last-resort request boundary: retain a correlation reference without
    // disclosing credentials, user input, request details or exception bodies.
    const ref = crypto.randomUUID();
    console.error('Edge router unexpected error', ref);
    return protectApiResponse(req, Response.json({ error: 'INTERNAL_ERROR', ref }, {
      status: 500,
      headers: { 'Cache-Control': 'no-store', 'Vary': 'Origin' },
    }));
  }
});
