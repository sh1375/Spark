import { connectionHeaders } from "../_shared/sessionConnection.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";
import { authDbConnection } from "../_shared/scopedAuthDb.ts";
import { hmacSha256Hex } from "../_shared/crypto.ts";

const MAX_BODY_BYTES = 4096;
const MAX_IDENTIFIER_LEN = 256;
const MAX_PASSWORD_LEN = 1024;

const baseHeaders: Record<string, string> = {
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
  "Cache-Control": "no-store",
  "Pragma": "no-cache",
  "Vary": "Origin",
};

type LoginMethod = "username" | "email" | "phone";
type PasswordCredential = { email: string; password: string } | { phone: string; password: string };
type JsonObject = Record<string, unknown>;

const {db,scoped}=authDbConnection(Deno.env.get("SPARK_PASSWORD_DB_URL")||"","spark_password_gateway");

function publicApiKey(): string {
  const rawPublishableKeys = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
  if (rawPublishableKeys) {
    try {
      const keys = JSON.parse(rawPublishableKeys) as Record<string, unknown>;
      if (typeof keys.default === "string" && keys.default.length > 0) return keys.default;
    } catch {
      // Fall through to the legacy public key for backward compatibility.
    }
  }
  return Deno.env.get("SUPABASE_ANON_KEY") ?? "";
}

function corsHeaders(allowedOrigin: string | null): Record<string, string> {
  const headers: Record<string, string> = { ...baseHeaders };
  if (allowedOrigin) headers["Access-Control-Allow-Origin"] = allowedOrigin;
  return headers;
}

function json(data: unknown, status: number, allowedOrigin: string | null): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders(allowedOrigin), "Content-Type": "application/json" },
  });
}

function resultObject(value: unknown): JsonObject | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;
}

async function getConfig(): Promise<{ origins: string[]; pepper: string }> {
  if (!db) throw new Error("DB_UNAVAILABLE");
  const rows = await db`select allowed_origins, pepper from public.get_phone_auth_config()`;
  const row = rows[0];
  if (!row) throw new Error("CONFIG_UNAVAILABLE");
  return {
    origins: Array.isArray(row.allowed_origins) ? row.allowed_origins.filter((value): value is string => typeof value === "string") : [],
    pepper: typeof row.pepper === "string" ? row.pepper : "",
  };
}

function checkOrigin(origin: string | null, allowedOrigins: string[]): string | null {
  if (!origin) return null;
  return allowedOrigins.includes(origin) ? origin : null;
}

function canonicalizePhone(input: string): string | null {
  const value = input.trim().replace(/[\s\-()]/g, "");
  if (/^\+989\d{9}$/.test(value)) return value.slice(1);
  if (/^989\d{9}$/.test(value)) return value;
  if (/^09\d{9}$/.test(value)) return `98${value.slice(1)}`;
  if (/^00989\d{9}$/.test(value)) return value.slice(2);
  return null;
}

// Anchor failure padding to the beginning of credential processing rather
// than adding a variable delay after account lookup. Existing rate limits
// remain in force; slow dependencies are never held beyond this timing floor.
function credentialFailureDelay(startedAt: number): Promise<void> {
  const ms = Math.max(0, 1000 + Math.floor(Math.random() * 250) - (performance.now() - startedAt));
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function base64UrlDecode(value: string): string {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  return atob(normalized + padding);
}

function isValidUuid(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

function hasPasswordAmr(amr: unknown): boolean {
  return Array.isArray(amr) && amr.some((item: unknown) => {
    const record = resultObject(item);
    return record?.method === "password";
  });
}

function confirmedEmail(user: JsonObject): string | null {
  return typeof user.email === "string" && user.email.length > 0 && user.email_confirmed_at
    ? user.email
    : null;
}

function confirmedPhone(user: JsonObject): string | null {
  if (typeof user.phone !== "string" || user.phone.length === 0 || !user.phone_confirmed_at) return null;
  const canonical = canonicalizePhone(user.phone);
  return canonical ? `+${canonical}` : null;
}

function chooseConfirmedCredential(authUser: JsonObject, password: string): PasswordCredential | null {
  const email = confirmedEmail(authUser);
  if (email) return { email, password };
  const phone = confirmedPhone(authUser);
  if (phone) return { phone, password };
  return null;
}

async function localLogout(accessToken: string): Promise<void> {
  try {
    await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/logout?scope=local`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "apikey": publicApiKey(),
        "Content-Type": "application/json",
      },
    });
  } catch {
    // Gateway authorization still makes an un-authorized session unusable if logout fails.
  }
}

async function recordAuthFailure(userId: string, identifierHash: string, ipHash: string): Promise<void> {
  if (!db) return;
  try {
    await db`select public.record_auth_failure(${userId}::uuid, ${identifierHash}, ${ipHash})`;
  } catch {
    // Never block the generic credential response on bookkeeping failure.
  }
}

async function resolveTargetUserId(method: LoginMethod, canonicalIdentifier: string): Promise<string | null> {
  if (!db) throw new Error("DB_UNAVAILABLE");

  if (method === "username") {
    const rows = scoped ? await db`select user_id from spark_worker_api.password_resolve_profile('username',${canonicalIdentifier})` : await db`
      select user_id
      from public.profiles
      where normalized_username = ${canonicalIdentifier}
      limit 2
    `;
    if (rows.length > 1) throw new Error("AMBIGUOUS_IDENTIFIER");
    return isValidUuid(rows[0]?.user_id) ? rows[0].user_id : null;
  }

  if (method === "phone") {
    const rows = await db`select user_id from public.resolve_phone_password_login_v1(${canonicalIdentifier})`;
    if (rows.length > 1) throw new Error("AMBIGUOUS_IDENTIFIER");
    return isValidUuid(rows[0]?.user_id) ? rows[0].user_id : null;
  }

  const rows = scoped ? await db`select user_id from spark_worker_api.password_resolve_profile('email',${canonicalIdentifier})` : await db`
    select user_id
    from public.profiles
    where normalized_email = ${canonicalIdentifier}
    limit 2
  `;
  if (rows.length > 1) throw new Error("AMBIGUOUS_IDENTIFIER");
  return isValidUuid(rows[0]?.user_id) ? rows[0].user_id : null;
}

async function getAuthUserForCredential(userId: string): Promise<JsonObject | null> {
  if (!db) throw new Error("DB_UNAVAILABLE");
  const rows = scoped ? await db`select id,email,phone,email_confirmed_at,phone_confirmed_at from spark_worker_api.password_auth_identity(${userId}::uuid)` : await db`
    select id, email, phone, email_confirmed_at, phone_confirmed_at
    from auth.users
    where id = ${userId}::uuid
      and deleted_at is null
    limit 1
  `;
  return rows[0] ? rows[0] as JsonObject : null;
}

const nativeCodeEnabled = Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_ENABLED")==="true";
type NativeConfig = {client_id:string;redirect_uri:string;authOrigin:string;appOrigin:string;key:string};
function canonical32(v:unknown):v is string {
  if(typeof v!=="string"||! /^[A-Za-z0-9_-]{43}$/.test(v))return false;
  try {const decoded=base64UrlDecode(v); return decoded.length===32 && btoa(decoded).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"")===v;}catch{return false;}
}
function nativeConfig():NativeConfig|null {
  try {
    const client_id=Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_CLIENT")??"";
    const redirect_uri=Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_REDIRECT")??"";
    const authOrigin=Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN")??"";
    const key=Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_KEY")??"";
    const redirect=new URL(redirect_uri),auth=new URL(authOrigin);
    if(!/^[A-Za-z0-9._-]{1,128}$/.test(client_id)||!canonical32(key)||auth.protocol!=="https:"||auth.origin!==authOrigin||redirect.protocol!=="https:"||redirect.href!==redirect_uri||redirect.username||redirect.password||redirect.pathname!=="/auth/callback"||redirect.search||redirect.hash||redirect.origin===auth.origin)return null;
    return {client_id,redirect_uri,authOrigin,appOrigin:redirect.origin,key};
  }catch{return null;}
}
async function codeHash(code:string):Promise<string> {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(code))),b=>b.toString(16).padStart(2,"0")).join("");
}
async function nativeCodePost(config:NativeConfig,action:"authorize"|"exchange",body:Record<string,unknown>):Promise<{status:number;data:JsonObject|null}> {
  // Fixed private Docker service, never an externally derived URL. A required
  // TLS configuration cannot fall back to plaintext on any error.
  const encoded=Deno.env.get("SPARK_NATIVE_AUTH_CA_B64")||"";
  const required=Deno.env.get("SPARK_NATIVE_AUTH_TLS_REQUIRED")==="true";
  let client:Deno.HttpClient|undefined;
  try {
    if(required||encoded){
      if(!encoded||encoded.length>16384)throw new Error("AUTH_TLS_CONFIGURATION");
      const ca=atob(encoded);
      if(!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n?$/.test(ca))throw new Error("AUTH_TLS_CONFIGURATION");
      client=Deno.createHttpClient({caCerts:[ca]});
    }
    const origin=client?"https://auth:9999":"http://auth:9999";
    const r=await fetch(origin+"/spark/native-password/"+action,{
      ...(client?{client}:{}),method:"POST",redirect:"error",signal:AbortSignal.timeout(10000),
      headers:{"Content-Type":"application/json","X-Spark-Native-Code-Key":config.key},
      body:JSON.stringify(body),
    });
    const result=r.ok ? resultObject(await r.json()):null;
    if(!r.ok)await r.body?.cancel();
    return {status:r.status,data:result};
  }finally{client?.close();}
}
async function exchangeNativePasswordCode(req:Request,origin:string,config:NativeConfig,body:JsonObject):Promise<Response> {
  if(!db||origin!==config.appOrigin||body.client_id!==config.client_id||body.redirect_uri!==config.redirect_uri||!canonical32(body.code)||!canonical32(body.state)||typeof body.code_verifier!=="string"||! /^[A-Za-z0-9._~-]{43,128}$/.test(body.code_verifier)||Object.keys(body).some(k=>!["operation","client_id","redirect_uri","code","state","code_verifier"].includes(k)))return json({error:"INVALID_REQUEST"},400,origin);
  const digest=await codeHash(body.code),stateHash=await codeHash(body.state);
  const rows=scoped?await db`select login_method,target_user_id,identifier_hash,ip_hash from spark_worker_api.password_context_read(${digest},${stateHash})`:await db`select login_method,target_user_id,identifier_hash,ip_hash from private.spark_password_code_gateway_context where code_hash=${digest} and state_hash=${stateHash} and expires_at>clock_timestamp()-interval '10 minutes' limit 1`;
  const context=rows[0];
  if(!context||!["username","email","phone"].includes(context.login_method))return json({error:"INVALID_CREDENTIALS"},401,origin);
  const native=await nativeCodePost(config,"exchange",{client_id:config.client_id,redirect_uri:config.redirect_uri,code:body.code,state:body.state,code_verifier:body.code_verifier});
  if(native.status!==200||!native.data)return json({error:native.status>=500?"LOGIN_UNAVAILABLE":"INVALID_CREDENTIALS"},native.status>=500?503:401,origin);
  const a=native.data.access_token,r=native.data.refresh_token,u=resultObject(native.data.user)?.id;
  if(typeof a!=="string"||typeof r!=="string"||!isValidUuid(u)) {if(typeof a==="string")await localLogout(a);return json({error:"LOGIN_UNAVAILABLE"},503,origin);}
  try{
    // Re-check policy before releasing any token. Native code replay is still
    // sent to the issuer so it can invalidate the original native session.
    const m=(scoped?await db`select username_login,email_login,phone_login from spark_worker_api.password_login_methods()`:await db`select * from public.get_public_login_methods()`)[0];
    if(!m||m[context.login_method+"_login"]!==true){await localLogout(a);return json({error:"LOGIN_METHOD_DISABLED"},403,origin);}
    return await completePasswordGatewaySession(req,origin,context.login_method as LoginMethod,context.target_user_id??null,context.identifier_hash,context.ip_hash,a,r,u);
  }catch{
    await localLogout(a);return json({error:"LOGIN_UNAVAILABLE"},503,origin);
  }
}

async function completePasswordGatewaySession(req:Request, allowedOrigin:string, method:LoginMethod, targetUserId:string|null, identifierHash:string, ipHash:string, accessToken:string, refreshToken:string, userId:string):Promise<Response> {
  if (!db || !isValidUuid(userId) || !accessToken || !refreshToken) {
    if (accessToken) await localLogout(accessToken);
    return json({error:"LOGIN_UNAVAILABLE"},503,allowedOrigin);
  }
  const authClient = createClient(Deno.env.get("SUPABASE_URL")!,publicApiKey(),{auth:{autoRefreshToken:false,persistSession:false}});
  try {
    if (targetUserId && userId !== targetUserId) {
      await localLogout(accessToken);
      return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);
    }

    let jwtPayload: { sub?: string; session_id?: string; amr?: unknown };
    try {
      const parts = accessToken.split(".");
      if (parts.length < 2) throw new Error("INVALID_JWT");
      jwtPayload = JSON.parse(base64UrlDecode(parts[1]));
    } catch {
      await localLogout(accessToken);
      return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);
    }

    if (jwtPayload.sub !== userId || !hasPasswordAmr(jwtPayload.amr)) {
      await localLogout(accessToken);
      return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);
    }
    const sessionId = jwtPayload.session_id;
    if (!isValidUuid(sessionId)) {
      await localLogout(accessToken);
      return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);
    }

    const { data: verifiedUser, error: userError } = await authClient.auth.getUser(accessToken);
    if (userError || !verifiedUser?.user || verifiedUser.user.id !== userId) {
      await localLogout(accessToken);
      return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);
    }

    const authorizationRows = await db`
      select public.authorize_password_gateway_session_v1(
        ${sessionId}::uuid,
        ${userId}::uuid,
        ${method},
        ${identifierHash},
        ${ipHash}
      ) as result
    `;
    const authorization = resultObject(authorizationRows[0]?.result);
    if (!authorization || authorization.authorized !== true) {
      await localLogout(accessToken);
      return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);
    }

    const settingsRows = scoped ? await db`select session_management_enabled,session_idle_timeout_minutes,session_absolute_lifetime_minutes from spark_worker_api.password_session_settings()` : await db`
      select session_management_enabled, session_idle_timeout_minutes, session_absolute_lifetime_minutes
      from public.auth_security_settings
      where id = 1
      limit 1
    `;
    const settings = settingsRows[0];
    if (!settings) {
      await localLogout(accessToken);
      return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);
    }

    if (settings.session_management_enabled === true) {
      const idleMinutes = typeof settings.session_idle_timeout_minutes === "number" ? settings.session_idle_timeout_minutes : 480;
      const absoluteMinutes = typeof settings.session_absolute_lifetime_minutes === "number" ? settings.session_absolute_lifetime_minutes : 1440;
      const registrationRows = await db`
        select public.register_session_security_state_v2(
          ${sessionId}::uuid,
          ${userId}::uuid,
          ${idleMinutes},
          ${absoluteMinutes},
          ${req.headers.get("user-agent")?.slice(0, 200) ?? "unknown"},
          ${ipHash}
        ) as result
      `;
      const registration = resultObject(registrationRows[0]?.result);
      if (!registration || registration.ok !== true) {
        await localLogout(accessToken);
        return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);
      }
    }

    try {
      await db`select public.record_session_connection_service_v1(${sessionId}::uuid,${userId}::uuid,${JSON.stringify(connectionHeaders(req))}::jsonb)`;
    } catch { console.error('[session-context] persistence failed'); }

    return json(
      {
        access_token: accessToken,
        refresh_token: refreshToken,
        login_method: method,
      },
      200,
      allowedOrigin,
    );
  } catch {
    await localLogout(accessToken);
    return json({error:"LOGIN_UNAVAILABLE"},503,allowedOrigin);
  }
}

Deno.serve(async (req: Request) => {
  let allowedOrigin: string | null = null;
  let pepper = "";

  try {
    const config = await getConfig();
    pepper = config.pepper;
    allowedOrigin = checkOrigin(req.headers.get("Origin"), config.origins);
  } catch {
    return json({ error: "LOGIN_UNAVAILABLE" }, 503, null);
  }

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 200, headers: corsHeaders(allowedOrigin) });
  }
  if (!allowedOrigin) return json({ error: "INVALID_REQUEST" }, 400, null);
  if (req.method !== "POST") return json({ error: "METHOD_NOT_ALLOWED" }, 405, allowedOrigin);

  const contentType = req.headers.get("Content-Type") ?? "";
  if (!contentType.includes("application/json")) {
    return json({ error: "INVALID_CONTENT_TYPE" }, 400, allowedOrigin);
  }

  let rawBody: string;
  try {
    rawBody = await req.text();
  } catch {
    return json({ error: "INVALID_BODY" }, 400, allowedOrigin);
  }
  if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
    return json({ error: "BODY_TOO_LARGE" }, 400, allowedOrigin);
  }

  let body: JsonObject;
  try {
    const parsed=resultObject(JSON.parse(rawBody));
    if(!parsed)throw new Error("INVALID_BODY");
    body=parsed;
  } catch {
    return json({ error: "INVALID_BODY" }, 400, allowedOrigin);
  }

  const operation=body.operation;
  const codeConfig=nativeCodeEnabled?nativeConfig():null;
  if(nativeCodeEnabled){
    if(!codeConfig)return json({error:"LOGIN_UNAVAILABLE"},503,allowedOrigin);
    if(operation==="exchange"){
      try{return await exchangeNativePasswordCode(req,allowedOrigin,codeConfig,body);}catch{return json({error:"LOGIN_UNAVAILABLE"},503,allowedOrigin);}
    }
    if(operation!=="authorize"||allowedOrigin!==codeConfig.authOrigin||body.client_id!==codeConfig.client_id||body.redirect_uri!==codeConfig.redirect_uri||!canonical32(body.state)||!canonical32(body.code_challenge)||body.code_challenge_method!=="S256"||Object.keys(body).some(k=>!["operation","method","identifier","password","client_id","redirect_uri","state","code_challenge","code_challenge_method"].includes(k)))return json({error:"INVALID_REQUEST"},400,allowedOrigin);
  }else if(operation!==undefined){
    return json({error:"INVALID_REQUEST"},400,allowedOrigin);
  }

  if (typeof body.method !== "string" || typeof body.identifier !== "string" || typeof body.password !== "string") {
    return json({ error: "INVALID_BODY" }, 400, allowedOrigin);
  }
  if (!["username", "email", "phone"].includes(body.method)) {
    return json({ error: "INVALID_METHOD" }, 400, allowedOrigin);
  }

  const method = body.method as LoginMethod;
  const identifier = body.identifier;
  const password = body.password;

  if (!identifier || identifier.length > MAX_IDENTIFIER_LEN) {
    return json({ error: "INVALID_IDENTIFIER" }, 400, allowedOrigin);
  }
  if (!password || password.length > MAX_PASSWORD_LEN) {
    return json({ error: "INVALID_PASSWORD" }, 400, allowedOrigin);
  }
  if (pepper.length < 32 || !db) return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);

  const startedAt = performance.now();
  try {
    const methodsRows = scoped ? await db`select username_login,email_login,phone_login from spark_worker_api.password_login_methods()` : await db`select * from public.get_public_login_methods()`;
    const methods = methodsRows[0];
    if (!methods) return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);

    const methodEnabled =
      (method === "username" && methods.username_login === true) ||
      (method === "email" && methods.email_login === true) ||
      (method === "phone" && methods.phone_login === true);
    if (!methodEnabled) return json({ error: "LOGIN_METHOD_DISABLED" }, 403, allowedOrigin);

    let canonicalIdentifier = "";
    if (method === "phone") {
      const canonical = canonicalizePhone(identifier);
      if (!canonical) {
        await credentialFailureDelay(startedAt);
        return json({ error: "INVALID_CREDENTIALS" }, 401, allowedOrigin);
      }
      canonicalIdentifier = canonical;
    } else {
      canonicalIdentifier = identifier.trim().toLowerCase();
    }

    const clientIp =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip")?.trim() ||
      "0.0.0.0";
    const identifierHash = await hmacSha256Hex(
      pepper,
      `password-login|identifier|${method}|${canonicalIdentifier}`,
    );
    const ipHash = await hmacSha256Hex(pepper, `password-login|ip|${clientIp}`);

    const rateRows = await db`
      select public.consume_password_login_rate_limit_v1(
        ${method},
        ${identifierHash},
        ${ipHash},
        ${10},
        ${50},
        ${900}
      ) as result
    `;
    const rateResult = resultObject(rateRows[0]?.result);
    if (!rateResult) return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);
    if (rateResult.allowed !== true) {
      const retryAfter = typeof rateResult.retry_after_seconds === "number" ? rateResult.retry_after_seconds : 900;
      return json({ error: "RATE_LIMITED", retry_after_seconds: retryAfter }, 429, allowedOrigin);
    }

    const targetUserId = await resolveTargetUserId(method, canonicalIdentifier);
    let credential: PasswordCredential = {
      email: `invalid-${crypto.randomUUID()}@example.invalid`,
      password,
    };

    if (targetUserId) {
      const authUser = await getAuthUserForCredential(targetUserId);
      // A stale local profile has no usable authentication identity. Keep the
      // same generic credential response as all other unavailable identities;
      // database errors still fail closed as service errors.
      if (authUser) {
        const selected = chooseConfirmedCredential(authUser, password);
        if (selected) credential = selected;
      }
    } else if (method === "email") {
      credential = { email: canonicalIdentifier, password };
    }

    if (codeConfig) {
      const native=await nativeCodePost(codeConfig,"authorize",{...credential,client_id:codeConfig.client_id,redirect_uri:codeConfig.redirect_uri,state:body.state,code_challenge:body.code_challenge,code_challenge_method:"S256"});
      if(native.status!==200||!native.data||!canonical32(native.data.code)||native.data.state!==body.state||native.data.redirect_uri!==codeConfig.redirect_uri||native.data.client_id!==codeConfig.client_id){
        if(targetUserId&&native.status>=400&&native.status<500)await recordAuthFailure(targetUserId,identifierHash,ipHash);
        await credentialFailureDelay(startedAt);
        return json({error:native.status>=500?"LOGIN_UNAVAILABLE":"INVALID_CREDENTIALS"},native.status>=500?503:401,allowedOrigin);
      }
      const digest=await codeHash(native.data.code);
      const stateHash=await codeHash(body.state as string);
      if(scoped)await db`select spark_worker_api.password_context_write(${digest},${stateHash},${method},${targetUserId}::uuid,${identifierHash},${ipHash})`;
      else {
        await db`delete from private.spark_password_code_gateway_context where code_hash in (select code_hash from private.spark_password_code_gateway_context where expires_at<clock_timestamp()-interval '10 minutes' order by expires_at limit 256 for update skip locked)`;
      // Retain context through the replay window; native issuer handles atomic
      // consumption and valid replay revocation. No raw code or password stored.
      await db`insert into private.spark_password_code_gateway_context(code_hash,state_hash,login_method,target_user_id,identifier_hash,ip_hash,expires_at) values(${digest},${stateHash},${method},${targetUserId}::uuid,${identifierHash},${ipHash},clock_timestamp()+interval '120 seconds')`;
      }
      return json({code:native.data.code,state:body.state,redirect_uri:codeConfig.redirect_uri,client_id:codeConfig.client_id,expires_in:120},200,allowedOrigin);
    }

    const authClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      publicApiKey(),
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    const signInResult = await authClient.auth.signInWithPassword(credential);
    if (signInResult.error || !signInResult.data.session || !signInResult.data.user) {
      if (targetUserId) await recordAuthFailure(targetUserId, identifierHash, ipHash);
      await credentialFailureDelay(startedAt);
      return json({ error: "INVALID_CREDENTIALS" }, 401, allowedOrigin);
    }

    return await completePasswordGatewaySession(req, allowedOrigin, method,targetUserId,identifierHash,ipHash,signInResult.data.session.access_token,signInResult.data.session.refresh_token,signInResult.data.user.id);
  } catch {
    return json({ error: "LOGIN_UNAVAILABLE" }, 503, allowedOrigin);
  }
});
