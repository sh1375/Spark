// FaraPayamak REST contract (current docs + provider-owned SDK).
// https://docs.farapayamak.ir/webservice-rest
// https://docs.farapayamak.ir/webservice-rest/rest-shared-number/rest-base-service-number?lang=fa
// https://docs.farapayamak.ir/webservice-rest/rest-shared-number/rest-base-service-number-schedule?lang=fa
// https://github.com/Farapayamak/PHP/blob/main/lib/Rest_Client.php
// The current docs specify JSON and HTTPS. Do not copy the SDK's insecure TLS defaults.
// SOAP requires a current HTTPS WSDL and exact family contract; it is deliberately not exposed.
type Connection = { api_key?: string; username?: string; password?: string; token?: string; line_number?: string };
type Result = { ok: boolean; status: string; entries?: unknown; code?: string; messageId?: string };

const BASE = "https://rest.payamak-panel.com/api/";
const MAX_BATCH = 20;
const MAX_TEXT = 1600;
const routes: Record<string, string> = Object.freeze({
  balance: "SendSMS/GetCredit",
  base_price: "SendSMS/GetBasePrice",
  numbers: "SendSMS/GetUserNumbers",
  send: "SendSMS/SendSMS",
  pattern: "SendSMS/BaseServiceNumber",
  pattern_schedule: "SendSMS/BaseServiceNumberSchedule",
  delivery: "SendSMS/GetDeliveries2",
  send_smart: "SmartSMS/Send",
  send_smart_multiple: "SmartSMS/SendMultiple",
  delivery_smart: "SmartSMS/GetDeliveries2",
  delivery_smart_multiple: "SmartSMS/GetDeliveries",
});
const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
function invalid(): never { throw new Error("FARA_INVALID_INPUT"); }
function only(input: Record<string, unknown>, keys: readonly string[]) {
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).some((k) => !keys.includes(k))) invalid();
}
function digits(value: unknown): string {
  if (typeof value !== "string") invalid();
  return value.replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 0x6f0))
    .replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660));
}
function mobile(value: unknown): string {
  const local = digits(value).trim().replace(/^(?:\+98|0098|98)(9[0-9]{9})$/, "0$1");
  if (!/^09[0-9]{9}$/.test(local)) invalid();
  return local;
}
function line(value: unknown): string {
  const sender = digits(value).trim();
  if (!/^[0-9]{4,18}$/.test(sender)) invalid();
  return sender;
}
function text(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || Array.from(value).length > MAX_TEXT ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) invalid();
  return value;
}
function credential(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 1024 ||
    /[\x00-\x1f\x7f]/.test(value)) throw new Error("FARA_CREDENTIALS_REQUIRED");
  return value;
}
function id(value: unknown): string {
  // Avoid precision loss from JSON numbers at the call boundary.
  if (typeof value !== "string" || !/^[1-9][0-9]{0,19}$/.test(value)) invalid();
  return value;
}
function bodyId(value: unknown): number {
  const n = typeof value === "string" && /^[1-9][0-9]{0,9}$/.test(value) ? Number(value) : value;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 1 || n > 2147483647) invalid();
  return n;
}
function schedule(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$/.test(value)) invalid();
  const [year, month, day, hour, minute, second] = value.match(/[0-9]+/g)!.map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (year < 2020 || year > 2099 || date.toISOString().slice(0, 19).replace("T", " ") !== value ||
      hour < 7 || hour > 22 || (hour === 22 && (minute || second))) invalid();
  // Provider documents local Iranian time; the fixed standard offset avoids ambiguous
  // UTC input. Reject stale/no-op schedules before making a paid request.
  if (date.getTime() - 210 * 60_000 <= Date.now()) invalid();
  return value;
}
function batch<T>(value: unknown, validate: (v: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BATCH) invalid();
  return value.map(validate);
}
function sourceLine(connection: Connection, value: unknown): string {
  return line(value ?? connection.line_number);
}
export function buildFaraRequest(connection: Connection, operation: string, input: Record<string, unknown>): { url: string; init: RequestInit } {
  if (!own(routes, operation)) throw new Error("FARA_UNSUPPORTED_OPERATION");
  const username = credential(connection.username);
  const password = credential(connection.api_key || connection.password);
  let fields: Record<string, unknown>;
  switch (operation) {
    case "balance":
    case "base_price":
    case "numbers":
      only(input, []);
      fields = {};
      break;
    case "send":
      only(input, ["to", "from", "text", "isFlash"]);
      if (input.isFlash !== undefined && typeof input.isFlash !== "boolean") invalid();
      fields = { to: mobile(input.to), from: sourceLine(connection, input.from), text: text(input.text), isFlash: input.isFlash ?? false };
      break;
    case "pattern":
    case "pattern_schedule":
      only(input, operation === "pattern" ? ["to", "text", "bodyId"] : ["to", "text", "bodyId", "scheduleDate"]);
      fields = { text: text(input.text), to: mobile(input.to), bodyId: bodyId(input.bodyId) };
      if (operation === "pattern_schedule") fields.scheduleDate = schedule(input.scheduleDate);
      break;
    case "delivery":
      only(input, ["recID"]);
      fields = { recID: id(input.recID) };
      break;
    case "send_smart":
      only(input, ["to", "from", "text", "fromSupportOne", "fromSupportTwo"]);
      fields = { to: mobile(input.to), text: text(input.text), from: sourceLine(connection, input.from),
        fromSupportOne: line(input.fromSupportOne), fromSupportTwo: line(input.fromSupportTwo) };
      break;
    case "send_smart_multiple": {
      only(input, ["to", "from", "text", "fromSupportOne", "fromSupportTwo"]);
      const recipients = batch(input.to, mobile), messages = batch(input.text, text);
      if (recipients.length !== messages.length || new Set(recipients).size !== recipients.length) invalid();
      fields = { to: recipients, text: messages, from: sourceLine(connection, input.from),
        fromSupportOne: line(input.fromSupportOne), fromSupportTwo: line(input.fromSupportTwo) };
      break;
    }
    case "delivery_smart":
      only(input, ["Id"]);
      fields = { Id: id(input.Id) };
      break;
    case "delivery_smart_multiple": {
      only(input, ["Ids"]);
      const ids = batch(input.Ids, id);
      if (new Set(ids).size !== ids.length) invalid();
      fields = { Ids: ids };
      break;
    }
    default:
      throw new Error("FARA_UNSUPPORTED_OPERATION");
  }
  // Credentials are taken exclusively from the saved server connection, not input.
  // SDK includes auth for GetDeliveries2; current docs say some recID-only methods
  // omit auth. Keep the provider's published SDK field mapping pending live contract test.
  return { url: BASE + routes[operation], init: {
    method: "POST", redirect: "error", credentials: "omit", cache: "no-store",
    headers: { "Content-Type": "application/json; charset=utf-8", Accept: "application/json" },
    body: JSON.stringify({ username, password, ...fields }),
  } };
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : null;
}
function shortCode(value: unknown): string | undefined {
  const s = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return typeof s === "string" && /^-?[0-9]{1,3}$/.test(s) ? s : undefined;
}
function receipt(value: unknown): string | undefined {
  // Accept a safe numeric ID only if exactly representable; large IDs must be strings.
  const s = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return typeof s === "string" && /^[1-9][0-9]{0,19}$/.test(s) ? s : undefined;
}
function decimal(value: unknown): string | undefined {
  const s = typeof value === "number" && Number.isFinite(value) ? String(value) : value;
  return typeof s === "string" && /^[0-9]{1,15}(?:\.[0-9]{1,6})?$/.test(s) ? s : undefined;
}
function unavailable(code = "FARA_UNVERIFIED_RESPONSE"): Result {
  return { ok: false, status: "unknown", code };
}
function applicationError(code: string | undefined): Result {
  return { ok: false, status: "rejected", code: code ?? "FARA_PROVIDER_REJECTED" };
}
const PATTERN_ERRORS = new Set(["-112","-111","-110","-109","-108","-10","-9","-8","-6","-5","-4","-3","-2","-1","0","2","6","7","10","11","12","18","19"]);
export function parseFaraResult(operation: string, status: number, body: unknown): Result {
  if (!own(routes, operation)) return unavailable("FARA_UNSUPPORTED_OPERATION");
  if (!Number.isInteger(status) || status < 100 || status > 599) return unavailable("FARA_HTTP_INVALID");
  if (status === 408 || status >= 500) return unavailable("HTTP_" + status);
  if (status < 200 || status >= 300) return applicationError("HTTP_" + status);
  const response = record(body);
  if (!response || !own(response, "RetStatus") || !own(response, "Value")) return unavailable();
  const ret = shortCode(response.RetStatus);
  if (ret === undefined) return unavailable();
  const value = response.Value;
  if (ret !== "1") return applicationError(shortCode(value) ?? ret);
  switch (operation) {
    case "balance":
    case "base_price": {
      const amount = decimal(value);
      return amount === undefined ? unavailable() : { ok: true, status: "ok", entries: { amount } };
    }
    case "numbers": {
      // Return only a count of explicitly valid service-number values. The SDK
      // does not specify the active response schema or authorize exposing PII.
      if (!Array.isArray(value) || value.length > 1000 ||
        value.some((v) => typeof v !== "string" || !/^[0-9]{4,18}$/.test(v))) return unavailable();
      return { ok: true, status: "ok", entries: { count: value.length } };
    }
    case "send":
    case "pattern":
    case "pattern_schedule":
    case "send_smart": {
      const code = shortCode(value);
      if (code !== undefined && PATTERN_ERRORS.has(code)) return applicationError(code);
      const messageId = receipt(value);
      // Pattern docs require >15-digit receipt; scheduled pattern explicitly
      // has a shorter receipt example. Don't infer acceptance from tiny codes.
      const minLength = (operation === "pattern" || operation === "send") ? 16 : 4;
      if (!messageId || messageId.length < minLength) return unavailable();
      return { ok: true, status: "accepted", messageId };
    }
    case "send_smart_multiple": {
      if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BATCH) return unavailable();
      const ids = value.map(receipt);
      if (ids.some(v => !v || v.length < 4) || new Set(ids).size !== ids.length) return unavailable();
      // No recipient or arbitrary provider body is surfaced.
      return { ok: true, status: "accepted", entries: ids.map(messageId => ({ messageId })) };
    }
    case "delivery":
    case "delivery_smart": {
      const code = shortCode(value);
      if (code === undefined) return unavailable();
      // Official SDK lacks the current delivery code table. Report lookup with
      // its numeric code rather than wrongly claiming delivered/rejected.
      return { ok: true, status: "provider_status", code };
    }
    case "delivery_smart_multiple": {
      if (!Array.isArray(value) || value.length < 1 || value.length > MAX_BATCH) return unavailable();
      const entries: { messageId: string; code: string }[] = [];
      for (const row of value) {
        const data = record(row);
        const messageId = receipt(data?.Id);
        const code = shortCode(data?.Status);
        if (!messageId || code === undefined) return unavailable();
        entries.push({ messageId, code });
      }
      if (new Set(entries.map(row => row.messageId)).size !== entries.length) return unavailable();
      return { ok: true, status: "provider_status", entries };
    }
    default: return unavailable("FARA_UNSUPPORTED_OPERATION");
  }
}
