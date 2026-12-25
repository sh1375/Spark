// Keep provider credentials server-side. The UI receives only configured flags.
const KEYS = ["username", "password", "token"] as const;
type Key = typeof KEYS[number];
type Secrets = Partial<Record<Key, string | null>>;
export interface RahyabSettingsRow extends Secrets {
  id?: string;
  short_code?: string | null;
  soap_url?: string | null;
  is_active?: boolean | null;
}
export function publicRahyabSettings(row: RahyabSettingsRow | null) {
  if (!row) return null;
  return {
    short_code: row.short_code ?? "",
    soap_url: row.soap_url ?? "",
    is_active: row.is_active === true,
    username_configured: Boolean(row.username),
    password_configured: Boolean(row.password),
    token_configured: Boolean(row.token),
  };
}
export function rahyabSecretsPatch(input: Record<string, unknown>, existing: RahyabSettingsRow | null) {
  const patch: Partial<Record<Key,string>> = {};
  for (const key of KEYS) {
    const next = input[key];
    const clear = input[`clear_${key}`];
    if (next !== undefined && typeof next !== "string") throw new Error("INVALID_SECRET");
    if (clear !== undefined && typeof clear !== "boolean") throw new Error("INVALID_CLEAR");
    if (clear === true) {
      if (next) throw new Error("CONFLICTING_SECRET_ACTION");
      patch[key] = "";
    } else if (typeof next === "string" && next.length > 0) {
      patch[key] = next;
    } else if (!existing) {
      patch[key] = "";
    }
  }
  const username = patch.username ?? existing?.username ?? "";
  const token = patch.token ?? existing?.token ?? "";
  if (input.is_active === true && !username && !token) throw new Error("MISSING_IDENTITY");
  return patch;
}
// Only known values, including XML-escaped or URL-encoded representations,
// are retained for redaction. Raw vendor diagnostics are omitted entirely.
export function redactProviderText(value: string | undefined, credentials: string[]) {
  if (value === undefined) return undefined;
  let result = value;
  const variants = new Set<string>();
  for (const s of credentials) {
    if (!s) continue;
    variants.add(s);
    variants.add(s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;"));
    variants.add(encodeURIComponent(s));
  }
  for (const s of [...variants].sort((a,b) => b.length-a.length)) result=result.split(s).join("[redacted]");
  return result;
}
