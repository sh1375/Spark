// Daily-report delivery diagnostics intentionally exclude every provider response
// body, outbound message, telephone, recipient ID and arbitrary exception text.
const codes = new Set([
  "SMS_PROVIDER_CONFIG_INVALID", "SMS_PROVIDER_TIMEOUT", "SMS_PROVIDER_CONNECTION_FAILED",
  "PROVIDER_TRANSPORT_ERROR", "SMS_PROVIDER_REJECTED", "SMS_DISPATCH_FAILED",
  "SMS_PROVIDER_OUTCOME_UNKNOWN", "SMS_PROVIDER_ORIGIN_NOT_ALLOWED",
  "SMS_PROVIDER_METHOD_NOT_ALLOWED", "DEFERRED_BY_SMS_POLICY",
]);
const states = new Set(["accepted", "sent", "rejected", "unknown", "failed", "deferred"]);
type Dict = Record<string, unknown>;
export function dailySmsDiagnostic(input: unknown) {
  const x: Dict = input !== null && typeof input === "object" && !Array.isArray(input) ? input as Dict : {};
  const code = typeof x.errorCode === "string" && codes.has(x.errorCode) ? x.errorCode
    : typeof x.reason === "string" && codes.has(x.reason) ? x.reason : null;
  const ok = x.ok === true;
  return { ok, errorCode: code ?? (ok ? null : "SMS_DISPATCH_FAILED"),
    status: typeof x.status === "string" && states.has(x.status) ? x.status : null };
}
export function dailyProviderId(value: unknown): string | null {
  if(typeof value === "number") return Number.isSafeInteger(value) && value >= 0 ? String(value) : null;
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) ? value : null;
}
export function dailyProviderCost(value: unknown): number | null {
  if(typeof value !== "number" && (typeof value !== "string" || !/^\d{1,15}(?:\.\d{1,8})?$/.test(value))) return null;
  const num=Number(value);
  return Number.isFinite(num)&&num>=0&&num<=Number.MAX_SAFE_INTEGER?num:null;
}
