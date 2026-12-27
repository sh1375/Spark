import { allowedOutboundOrigin } from "./outboundOriginPolicy.ts";

const BUILTIN_SMS_ORIGINS = "https://api.sms.ir,https://rahyabbulk.ir:8443";
export function allowedSmsOrigin(value: string, extraOrigins = ""): boolean {
  try { const url = new URL(value); if (!secureEndpoint(value) || url.hash) return false; allowedOutboundOrigin(url.origin, [BUILTIN_SMS_ORIGINS, extraOrigins].filter(Boolean).join(",")); return true; } catch { return false; }
}
export function secureEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

export async function smsFetch(url: string, init: RequestInit): Promise<Response> {
  if (!secureEndpoint(url)) throw new Error("SMS_HTTPS_REQUIRED");
  const extraOrigins = typeof Deno !== "undefined" ? Deno.env.get("SPARK_SMS_ALLOWED_ORIGINS") || "" : "";
  if (!allowedSmsOrigin(url, extraOrigins)) throw new Error("SMS_ORIGIN_NOT_ALLOWED");
  return fetch(url, { ...init, redirect: "error" });
}
