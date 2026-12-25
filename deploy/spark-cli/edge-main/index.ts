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

let browserOrigins = "";
try {
  browserOrigins = Deno.readTextFileSync("/home/deno/functions/main/browser-origins").trim();
} catch (error) {
  if (!(error instanceof Deno.errors.NotFound)) throw error;
}

Deno.serve(async (req: Request) => {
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

  const servicePath = `/home/deno/functions/${serviceName}`;
  console.error(`serving the request with ${servicePath}`);

  const memoryLimitMb = 150;
  const workerTimeoutMs = ["chat-attachment-upload", "task-attachment-upload", "minutes-attachment-upload"].includes(serviceName) ? 125_000 : 60_000;
  const noModuleCache = false;
  const importMapPath = "/home/deno/functions/deno.jsonc";
  const envVarsObj = {
    ...Deno.env.toObject(),
    ...(browserOrigins ? { SPARK_ALLOWED_ORIGINS: browserOrigins } : {}),
    SUPABASE_FUNCTION_SLUG: serviceName,
  };
  const envVars = Object.keys(envVarsObj).map((key) => [key, envVarsObj[key]]);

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
});
