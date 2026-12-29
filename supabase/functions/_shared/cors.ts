import { reportEdgeFailure, edgeResource } from "./edgeFailure.ts";

type Handler = (req: Request) => Response | Promise<Response>;

// Host and forwarding headers are not a trust boundary. Configure the public
// origin explicitly when the Edge runtime sees an internal proxy URL.
export function withCors(handler: Handler, read = (key: string) => Deno.env.get(key)): Handler {
  return async req => {
    const origin = req.headers.get("Origin");
    if (origin !== null) {
      const allowed = (read("SPARK_ALLOWED_ORIGINS")?.trim() || read("PHONE_LOGIN_ALLOWED_ORIGINS") || "")
        .split(",").map(s => s.trim());
      const api = read("PUBLIC_API_BASE_URL");
      if (api) {
        try { allowed.push(new URL(api).origin); } catch { /* fail closed */ }
      }
      let valid = false;
      try {
        const url = new URL(origin);
        valid = ["https:", "http:"].includes(url.protocol) && url.origin === origin &&
          allowed.includes(origin);
      } catch { /* opaque or malformed origin */ }
      if (!valid) return new Response(null, { status: 403, headers: { Vary: "Origin", "Cache-Control": "no-store" } });
    }
    let result: Response;
    try {
      result = await handler(req);
    } catch {
      const incidentId = reportEdgeFailure(edgeResource(req), "UNHANDLED_EXCEPTION");
      result = Response.json({ error: "INTERNAL_ERROR", incidentId }, { status: 500, headers: { "Cache-Control": "no-store" } });
    }
    const headers = new Headers(result.headers);
    headers.delete("Access-Control-Allow-Origin");
    headers.append("Vary", "Origin");
    // Edge endpoints return dynamic API data, not public static assets.
    // CORS-authorized fetch remains supported, but no-cors embeds of
    // authenticated responses must not expose resources to other origins.
    if (req.method !== "OPTIONS") {
      headers.set("Cache-Control", "private, no-store");
      headers.set("X-Content-Type-Options", "nosniff");
      if (req.headers.has("Authorization") || req.headers.has("Cookie")) {
        headers.set("Cross-Origin-Resource-Policy", "same-origin");
      }
    }
    if (origin) headers.set("Access-Control-Allow-Origin", origin);
    if (req.method === "OPTIONS" && result.ok) {
      if (!headers.has("Access-Control-Allow-Methods")) headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
      if (!headers.has("Access-Control-Allow-Headers")) {
        headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type, x-client-info");
      }
    }
    return new Response(result.body, { status: result.status, statusText: result.statusText, headers });
  };
}
