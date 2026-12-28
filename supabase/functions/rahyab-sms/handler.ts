import { publicRahyabSettings, rahyabSecretsPatch } from "./settingsPolicy.ts";
import { legacyRahyabError, legacySoapDiagnosticFields, legacySoapDiagnosticUrl, publicLegacyAccountXml } from "./legacyDiagnostics.ts";
import { reportEdgeFailure } from "../_shared/edgeFailure.ts";
import { smsFetch, secureEndpoint } from "../_shared/smsTransport.ts";
import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2.112.3";
import {
  requireFullAuthAccess,
  deniedResponse,
} from "../_shared/requireFullAuthAccess.ts";

const corsHeaders = {
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

// ── SOAP helpers ──────────────────────────────────────────────────────────────

function soapEnvelope(action: string, params: Record<string, string>): string {
  const inner = Object.entries(params)
    .map(([k, v]) => `<${k}>${escapeXml(v)}</${k}>`)
    .join("");
  return `<?xml version="1.0" encoding="utf-8"?>
<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
  <soap:Body>
    <${action} xmlns="http://tempuri.org/">${inner}</${action}>
  </soap:Body>
</soap:Envelope>`;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function extractResult(xml: string, action: string): string {
  const tag = `${action}Result`;
  const m = xml.match(new RegExp(`<(?:[^:]+:)?${tag}[^>]*>([\\s\\S]*?)<\\/(?:[^:]+:)?${tag}>`));
  if (!m) return "";
  return m[1]
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .trim();
}

async function callSoap(
  callerSignal: AbortSignal,
  url: string,
  action: string,
  params: Record<string, string>,
  timeoutMs = 20000,
): Promise<{
  ok: boolean;
  result: string;
  rawXml?: string;
  error?: string;
  responseStatus?: number;
  durationMs?: number;
  requestTimestamp?: string;
}> {
  const soapAction = `http://tempuri.org/${action}`;
  const body = soapEnvelope(action, params);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const t0 = Date.now();
  const requestTimestamp = new Date().toISOString();

  try {
    const res = await smsFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "text/xml; charset=utf-8",
        "SOAPAction": `"${soapAction}"`,
      },
      body,
      signal: AbortSignal.any([controller.signal, callerSignal]),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, result: "", error: legacyRahyabError(undefined, res.status), responseStatus: res.status, durationMs: Date.now()-t0, requestTimestamp };
    }
    const reader=res.body?.getReader();
    if(!reader)return {ok:false,result:"",error:legacyRahyabError(""),responseStatus:res.status,durationMs:Date.now()-t0,requestTimestamp};
    const bytes=new Uint8Array(512*1024);let used=0;
    try {
      for(;;){const {done,value}=await reader.read();if(done)break;if(value.byteLength>bytes.length-used){void reader.cancel().catch(()=>undefined);throw new Error("PROVIDER_RESPONSE_LIMIT");}bytes.set(value,used);used+=value.byteLength;}
    } finally {reader.releaseLock();}
    const rawXml=new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(0,used));
    const result = extractResult(rawXml, action);
    return { ok: true, result, rawXml, responseStatus: res.status, durationMs: Date.now()-t0, requestTimestamp };
  } catch {
    const durationMs = Date.now() - t0;
    const msg = legacyRahyabError(controller.signal.aborted || callerSignal.aborted ? "timeout" : "");
    reportEdgeFailure("rahyab-sms", "UNEXPECTED_FAILURE");
    return { ok: false, result: "", error: msg, durationMs, requestTimestamp };
  } finally {clearTimeout(timer);}
}

// ── Parse helpers ─────────────────────────────────────────────────────────────

function parseGetInfo(result: string): { ok: boolean; credit: string; expireDate: string; error?: string } {
  if (!result.startsWith("OK")) return { ok: false, credit: "", expireDate: "", error: result };
  const parts = result.split(";");
  const credit=parts[1]?.trim()??"",expireDate=parts[2]?.trim()??"";
  if(!/^\d{1,20}(?:\.\d{1,8})?$/.test(credit)||(expireDate!==""&&!/^\d{4}[-/]\d{1,2}[-/]\d{1,2}(?:[ T]\d{2}:\d{2}:\d{2})?$/.test(expireDate)))return {ok:false,credit:"",expireDate:"",error:"INVALID_ACCOUNT_INFO"};
  return { ok: true, credit, expireDate };
}

function parseSendOk(result: string): { ok: boolean; returnIds: string[]; error?: string } {
  if (!result.startsWith("Send OK")) {
    return { ok: false, returnIds: [], error: result };
  }
  const m = result.match(/<ReturnIDs>(.*?)<\/ReturnIDs>/s);
  const ids = m ? m[1].split(";").map(id=>id.trim()).filter(id => id && id !== "-1") : [];
  if(!ids.length||ids.some(id=>!/^\d{1,20}$/.test(id)))return {ok:false,returnIds:[],error:"INVALID_SEND_RESULT"};
  return { ok: true, returnIds: ids };
}

function getCdata(inner: string, tag: string): string {
  const m = inner.match(new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>|([\\s\\S]*?))<\\/${tag}>`));
  if (!m) return "";
  return (m[1] ?? m[2] ?? "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .trim();
}

function parseReceiveXml(xml: string): { rowId: string; dateTime: string; sender: string; receiver: string; message: string }[] {
  const items: { rowId: string; dateTime: string; sender: string; receiver: string; message: string }[] = [];
  const blocks = xml.matchAll(/<sms[^>]*>([\s\S]*?)<\/sms>/g);
  for (const b of blocks) {
    const inner = b[1];
    items.push({
      rowId:    getCdata(inner, "rowID"),
      dateTime: getCdata(inner, "time"),
      sender:   getCdata(inner, "origAddr"),
      receiver: getCdata(inner, "destAddr"),
      message:  getCdata(inner, "message"),
    });
  }
  return items;
}

function parseDelivery(returnIds: string[], result: string): Record<string, number> {
  const statuses = result.split(";");
  const map: Record<string, number> = Object.create(null);
  returnIds.forEach((id, i) => {
    const s = statuses[i];
    if (typeof id==="string" && /^\d{1,20}$/.test(id.trim()) && s !== undefined && /^-?\d{1,3}$/.test(s.trim())) {
      map[id.trim()] = parseInt(s.trim(), 10);
    }
  });
  return map;
}

function adminClient() {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { autoRefreshToken: false, persistSession: false } },
  );
}

/**
 * Validates the caller. Accepts two token forms:
 *  1. SUPABASE_SERVICE_ROLE_KEY — trusted internal service-to-service call
 *     (used when send-sms proxies here on behalf of an authenticated admin).
 *  2. A valid Supabase user JWT belonging to an active admin (via centralized gate).
 *
 * Returns the authorization level or null if unauthorised.
 */
async function authorize(req: Request): Promise<"service" | "admin" | null> {
  const authHeader = req.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7);

  // 1. Constant-time compare against the service role key
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (serviceKey.length > 0) {
    const enc = new TextEncoder();
    const a = enc.encode(token);
    const b = enc.encode(serviceKey);
    if (a.length === b.length) {
      let diff = 0;
      for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
      if (diff === 0) return "service";
    }
  }

  // 2. Validate as an admin user via centralized auth gate
  const authResult = await requireFullAuthAccess(req);
  if (!authResult.ok) return null;
  const callerUserId = authResult.userId!;

  const supabase = adminClient();
  const { data: profile } = await supabase
    .from("profiles")
    .select("is_admin, is_active")
    .eq("user_id", callerUserId)
    .maybeSingle();
  if (!profile?.is_active || !profile?.is_admin) return null;
  return "admin";
}

// ── Main handler ──────────────────────────────────────────────────────────────

export async function handleRahyab(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });
  if (req.method !== "POST") return Response.json({ ok: false, error: "METHOD_NOT_ALLOWED" }, {
    status: 405, headers: { ...corsHeaders, "Allow": "POST, OPTIONS", "Cache-Control": "no-store" },
  });

  try {
    // ── Authentication & authorisation ──────────────────────────────────────
    const callerType = await authorize(req);
    if (!callerType) return deniedResponse();

    const supabase = adminClient();

    const body = await req.json();
    const action: string = body.action;

    // ── load_settings (admin only — not for internal service calls) ──────────
    if (action === "load_settings") {
      if (callerType !== "admin") return json({ ok: false, error: "Forbidden" }, 403);
      const { data, error } = await supabase.from("rahyab_settings").select("short_code,soap_url,is_active,username,password,token").limit(1).maybeSingle();
      if (error) return json({ ok: false, error: "SETTINGS_UNAVAILABLE" }, 503);
      return json({ ok: true, settings: publicRahyabSettings(data), warning: data && !secureEndpoint(data.soap_url) ? "SMS_HTTPS_REQUIRED" : null });
    }

    // ── save_settings (admin only): blanks preserve; explicit clear required.
    if (action === "save_settings") {
      if (callerType !== "admin") return json({ ok: false, error: "Forbidden" }, 403);
      const s = body.settings;
      if (!s || typeof s !== "object" || typeof s.soap_url !== "string" || typeof s.short_code !== "string" || typeof s.is_active !== "boolean") {
        return json({ ok: false, error: "INVALID_SETTINGS" }, 400);
      }
      if (!secureEndpoint(s.soap_url)) return json({ ok: false, error: "SMS_HTTPS_REQUIRED" }, 400);
      const existing = await supabase.from("rahyab_settings").select("id,username,password,token").limit(1).maybeSingle();
      if (existing.error) return json({ ok: false, error: "SETTINGS_UNAVAILABLE" }, 503);
      let secrets;
      try { secrets = rahyabSecretsPatch(s, existing.data); }
      catch { return json({ ok: false, error: "INVALID_CREDENTIAL_SETTINGS" }, 400); }
      const fields = {
        ...secrets, short_code: s.short_code, soap_url: s.soap_url, is_active: s.is_active,
      };
      // Never return credential values, even from a successful mutation.
      const saved = existing.data?.id
        ? await supabase.from("rahyab_settings").update({ ...fields, updated_at: new Date().toISOString() }).eq("id", existing.data.id).select("short_code,soap_url,is_active,username,password,token").single()
        : await supabase.from("rahyab_settings").insert([fields]).select("short_code,soap_url,is_active,username,password,token").single();
      if (saved.error || !saved.data) return json({ ok: false, error: "SETTINGS_SAVE_FAILED" }, 503);
      return json({ ok: true, settings: publicRahyabSettings(saved.data) });
    }

    // ── inbox (admin only) ───────────────────────────────────────────────────
    if (action === "inbox") {
      if (callerType !== "admin") return json({ ok: false, error: "Forbidden" }, 403);
      const { data } = await supabase
        .from("rahyab_inbox")
        .select("id,row_id,sender,receiver,message,received_at,is_read")
        .order("received_at", { ascending: false })
        .limit(200);
      return json({ ok: true, messages: data ?? [] });
    }

    // ── Resolve credentials: _providerOverride takes priority over DB ────────
    const override = body._providerOverride as Record<string, string> | undefined;

    let soapUrl: string;
    let uUsername: string;
    let uPassword: string;
    let uNumber: string;

    if (override) {
      soapUrl   = override.soap_url   || "";
      uUsername = override.token      || override.username || "";
      uPassword = override.password   || "12345";
      uNumber   = override.short_code || "";
    } else {
      const { data: settings } = await supabase
        .from("rahyab_settings")
        .select("soap_url,token,username,password,short_code")
        .limit(1)
        .maybeSingle();

      if (!settings) return json({ ok: false, error: "تنظیمات رهیاب رایان پیکربندی نشده است" }, 400);

      soapUrl   = settings.soap_url || "";
      uUsername = settings.token    || settings.username || "";
      uPassword = settings.password || "";
      uNumber   = settings.short_code || "";
    }

    if (!secureEndpoint(soapUrl)) return json({ ok: false, error: "SMS_HTTPS_REQUIRED" }, 400);
    if (!uUsername) return json({ ok: false, error: "نام کاربری یا توکن پیکربندی نشده است" }, 400);

    // ── get_info / test ───────────────────────────────────────────────────────
    if (action === "get_info" || action === "test") {
      const debugMode: boolean = body.debug === true;
      const soapParams = { uUsername, uPassword };
      const requestHeaders = {
        "Content-Type": "text/xml; charset=utf-8",
        "SOAPAction": `"http://tempuri.org/doGetInfo"`,
      };
      const soap = await callSoap(req.signal, soapUrl, "doGetInfo", soapParams);
      const debugEntry = debugMode ? {
        soapAction: "doGetInfo",
        url: legacySoapDiagnosticUrl(soapUrl),
        requestHeaders,
        requestBody: soapEnvelope("doGetInfo", legacySoapDiagnosticFields(soapParams)),
        requestTimestamp: soap.requestTimestamp,
        durationMs: soap.durationMs,
        responseStatus: soap.responseStatus,
        error: soap.error,
      } : null;
      const dbg = debugEntry ? { debug: [debugEntry] } : {};
      if (!soap.ok) return json({ ok: false, error: soap.error ?? "خطای SOAP", ...dbg });
      const info = parseGetInfo(soap.result);
      if (!info.ok) return json({ ok: false, error: legacyRahyabError(info.error) ?? "احراز هویت ناموفق", ...dbg });
      return json({ ok: true, credit: info.credit, expireDate: info.expireDate, ...dbg });
    }

    // ── send ──────────────────────────────────────────────────────────────────
    if (action === "send") {
      const mobiles: string[] = body.mobiles ?? [];
      const message: string = body.message ?? "";
      const isFarsi: boolean = body.isFarsi !== false;
      const isFlash: boolean = body.isFlash === true;
      const debugMode: boolean = body.debug === true;

      if (!mobiles.length) return json({ ok: false, error: "شماره موبایل وارد نشده" }, 400);
      if (!message.trim()) return json({ ok: false, error: "متن پیام وارد نشده" }, 400);
      if (!uNumber) return json({ ok: false, error: "شماره اختصاصی پیکربندی نشده است" }, 400);

      const CHUNK = 100;
      const allIds: string[] = [];
      const errors: string[] = [];
      const debugLogs: Array<{
        soapAction: string;
        url: string;
        requestHeaders: Record<string, string>;
        requestBody: string;
        requestTimestamp?: string;
        durationMs?: number;
        responseStatus?: number;
        responseHeaders?: Record<string, string>;
        responseBody?: string;
        parsedResult?: string;
        error?: string;
      }> = [];

      for (let i = 0; i < mobiles.length; i += CHUNK) {
        const chunk = mobiles.slice(i, i + CHUNK);
        const soapParams = {
          uUsername, uPassword, uNumber,
          uCellphones: chunk.join(";"),
          uMessage: message,
          uFarsi: isFarsi ? "true" : "false",
          uTopic: "false",
          uFlash: isFlash ? "true" : "false",
          uUDH: "",
        };
        const soapActionHeader = `"http://tempuri.org/doSendSMS"`;
        const requestHeaders = {
          "Content-Type": "text/xml; charset=utf-8",
          "SOAPAction": soapActionHeader,
        };

        const soap = await callSoap(req.signal, soapUrl, "doSendSMS", soapParams);

        if (debugMode) {
          debugLogs.push({
            soapAction: "doSendSMS",
            url: legacySoapDiagnosticUrl(soapUrl),
            requestHeaders,
            requestBody: soapEnvelope("doSendSMS", legacySoapDiagnosticFields(soapParams)),
            requestTimestamp: soap.requestTimestamp,
            durationMs: soap.durationMs,
            responseStatus: soap.responseStatus,
            error: soap.error,
          });
        }

        if (!soap.ok) { errors.push(soap.error ?? "خطای SOAP"); continue; }
        const parsed = parseSendOk(soap.result);
        if (!parsed.ok) { errors.push(legacyRahyabError(parsed.error) ?? "ارسال ناموفق"); continue; }
        allIds.push(...parsed.returnIds);

        if (i + CHUNK < mobiles.length) {
          await new Promise(r => setTimeout(r, 3100));
        }
      }

      return json({
        ok: errors.length === 0,
        sent: allIds.length,
        returnIds: allIds,
        errors,
        ...(debugMode ? { debug: debugLogs } : {}),
      });
    }

    // ── receive ───────────────────────────────────────────────────────────────
    if (action === "receive") {
      const lastRowId: number = body.lastRowId ?? 0;

      const soap = await callSoap(req.signal, soapUrl, "doReceiveSMS", {
        uUsername, uPassword, uLastRowID: String(lastRowId),
      });
      if (!soap.ok) return json({ ok: false, error: soap.error });

      const messages = parseReceiveXml(soap.result || soap.rawXml || "");

      for (const m of messages) {
        if (!m.rowId) continue;
        const received_at = m.dateTime
          ? new Date(m.dateTime.replace(/(\d{4})\/(\d{2})\/(\d{2})/, "$1-$2-$3")).toISOString()
          : new Date().toISOString();
        await supabase.from("rahyab_inbox").upsert(
          { row_id: parseInt(m.rowId, 10), sender: m.sender, receiver: m.receiver, message: m.message, received_at },
          { onConflict: "row_id" }
        );
      }

      const maxRowId = messages.reduce((max, m) => Math.max(max, parseInt(m.rowId || "0", 10)), lastRowId);
      return json({ ok: true, count: messages.length, messages, nextRowId: maxRowId });
    }

    // ── hello_world ───────────────────────────────────────────────────────────
    if (action === "hello_world") {
      const debugMode: boolean = body.debug === true;
      const soapParams = {};
      const requestHeaders = {
        "Content-Type": "text/xml; charset=utf-8",
        "SOAPAction": `"http://tempuri.org/HelloWorld"`,
      };
      const soap = await callSoap(req.signal, soapUrl, "HelloWorld", soapParams);
      const debugEntry = debugMode ? {
        soapAction: "HelloWorld",
        url: legacySoapDiagnosticUrl(soapUrl),
        requestHeaders,
        requestBody: soapEnvelope("HelloWorld", legacySoapDiagnosticFields(soapParams)),
        requestTimestamp: soap.requestTimestamp,
        durationMs: soap.durationMs,
        responseStatus: soap.responseStatus,
        error: soap.error,
      } : null;
      const dbg = debugEntry ? { debug: [debugEntry] } : {};
      if (!soap.ok) return json({ ok: false, error: soap.error ?? "خطای SOAP", ...dbg });
      if(!["Hello World","Hello World!"].includes(soap.result))return json({ok:false,error:legacyRahyabError(""),...dbg});
      return json({ ok: true, result: "Hello World", ...dbg });
    }

    // ── receive_by_flag ───────────────────────────────────────────────────────
    if (action === "receive_by_flag") {
      const debugMode: boolean = body.debug === true;
      const soapParams = { uUsername, uPassword };
      const requestHeaders = {
        "Content-Type": "text/xml; charset=utf-8",
        "SOAPAction": `"http://tempuri.org/doReceiveSMSByFlag"`,
      };
      const soap = await callSoap(req.signal, soapUrl, "doReceiveSMSByFlag", soapParams);
      const debugEntry = debugMode ? {
        soapAction: "doReceiveSMSByFlag",
        url: legacySoapDiagnosticUrl(soapUrl),
        requestHeaders,
        requestBody: soapEnvelope("doReceiveSMSByFlag", legacySoapDiagnosticFields(soapParams)),
        requestTimestamp: soap.requestTimestamp,
        durationMs: soap.durationMs,
        responseStatus: soap.responseStatus,
        error: soap.error,
      } : null;
      const dbg = debugEntry ? { debug: [debugEntry] } : {};
      if (!soap.ok) return json({ ok: false, error: soap.error, ...dbg });
      const messages = parseReceiveXml(soap.result || soap.rawXml || "");
      return json({ ok: true, count: messages.length, messages, ...dbg });
    }

    // ── get_info_xml ──────────────────────────────────────────────────────────
    if (action === "get_info_xml") {
      const debugMode: boolean = body.debug === true;
      const soapParams = { uUsername, uPassword };
      const requestHeaders = {
        "Content-Type": "text/xml; charset=utf-8",
        "SOAPAction": `"http://tempuri.org/getInfoXML"`,
      };
      const soap = await callSoap(req.signal, soapUrl, "getInfoXML", soapParams);
      const debugEntry = debugMode ? {
        soapAction: "getInfoXML",
        url: legacySoapDiagnosticUrl(soapUrl),
        requestHeaders,
        requestBody: soapEnvelope("getInfoXML", legacySoapDiagnosticFields(soapParams)),
        requestTimestamp: soap.requestTimestamp,
        durationMs: soap.durationMs,
        responseStatus: soap.responseStatus,
        error: soap.error,
      } : null;
      const dbg = debugEntry ? { debug: [debugEntry] } : {};
      if (!soap.ok) return json({ ok: false, error: soap.error ?? "خطای SOAP", ...dbg });
      const projection=publicLegacyAccountXml(soap.rawXml, soap.responseStatus??0);
      if(!projection)return json({ok:false,error:legacyRahyabError(soap.result),...dbg});
      return json({ok:true,...projection,...dbg});
    }

    // ── get_delivery ──────────────────────────────────────────────────────────
    if (action === "get_delivery") {
      const returnIds: string[] = body.returnIds ?? [];
      if (!returnIds.length) return json({ ok: false, error: "شناسه پیام وارد نشده" }, 400);

      const debugMode: boolean = body.debug === true;
      const CHUNK = 100;
      const deliveryMap: Record<string, number> = Object.create(null);
      const debugLogs: Array<{
        soapAction: string;
        url: string;
        requestHeaders: Record<string, string>;
        requestBody: string;
        requestTimestamp?: string;
        durationMs?: number;
        responseStatus?: number;
        responseHeaders?: Record<string, string>;
        responseBody?: string;
        parsedResult?: string;
        error?: string;
      }> = [];

      for (let i = 0; i < returnIds.length; i += CHUNK) {
        const chunk = returnIds.slice(i, i + CHUNK);
        const soapParams = { uUsername, uReturnIDs: chunk.join(";") };
        const requestHeaders = {
          "Content-Type": "text/xml; charset=utf-8",
          "SOAPAction": `"http://tempuri.org/doGetDelivery"`,
        };
        const soap = await callSoap(req.signal, soapUrl, "doGetDelivery", soapParams);
        if (debugMode) {
          debugLogs.push({
            soapAction: "doGetDelivery",
            url: legacySoapDiagnosticUrl(soapUrl),
            requestHeaders,
            requestBody: soapEnvelope("doGetDelivery", legacySoapDiagnosticFields(soapParams)),
            requestTimestamp: soap.requestTimestamp,
            durationMs: soap.durationMs,
            responseStatus: soap.responseStatus,
            error: soap.error,
          });
        }
        if (soap.ok) Object.assign(deliveryMap, parseDelivery(chunk, soap.result));
        if (i + CHUNK < returnIds.length) await new Promise(r => setTimeout(r, 1100));
      }

      return json({
        ok: true,
        delivery: deliveryMap,
        ...(debugMode ? { debug: debugLogs } : {}),
      });
    }

    return json({ ok: false, error: "عملیات نامعتبر" }, 400);

  } catch {
    const incidentId = reportEdgeFailure("rahyab-sms", "UNHANDLED_EXCEPTION");
    return json({ ok: false, error: "خطای داخلی سرور", incidentId }, 500);
  }
}
