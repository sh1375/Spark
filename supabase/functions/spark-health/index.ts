import { withCors } from "../_shared/cors.ts";
// Fixed probes only. Never return credentials, response bodies, hostnames or exceptions.
const headers = {
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json',
  'Access-Control-Allow-Headers': 'apikey, authorization, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};
let cached: { until: number; result: Promise<Response> } | undefined;
async function check() {
  const base = Deno.env.get('SUPABASE_URL')!;
  // Public health needs no administrative database, Storage or Auth privilege.
  const key = Deno.env.get('SUPABASE_ANON_KEY')!;
  const checks = await Promise.all(
    [
      ['database', '/rest/v1/rpc/spark_database_health_v1'],
      ['auth', '/auth/v1/health'],
      ['storage', '/storage/v1/status'],
    ].map(async ([name, path]) => {
      const start = performance.now();
      let ok = false;
      try {
        if (!base || !key) throw Error('health probe not configured');
        const res = await fetch(base + path, {
          redirect: 'error',
          headers: { apikey: key, Authorization: 'Bearer ' + key },
          signal: AbortSignal.timeout(3500),
        });
        if (name === 'database' && res.ok) ok = (await res.json()) === true;
        else {
          ok = res.ok;
          await res.body?.cancel();
        }
      } catch {
        ok = false;
      }
      return { name, ok, ms: Math.round(performance.now() - start) };
    }),
  );
  const ok = checks.every((c) => c.ok);
  return new Response(
    JSON.stringify({
      ok,
      status: ok ? 'healthy' : 'unhealthy',
      checked_at: new Date().toISOString(),
      checks: Object.fromEntries(checks.map((c) => [c.name, { ok: c.ok, ms: c.ms }])),
    }),
    { status: ok ? 200 : 503, headers },
  );
}
Deno.serve(withCors(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers });
  if (req.method !== 'GET') return new Response(null, { status: 405, headers });
  if (!cached || cached.until < Date.now()) cached = { until: Date.now() + 10000, result: check() };
  return (await cached.result).clone();
}));
