import assert from "node:assert/strict";
import test from "node:test";
import { buildFaraRequest, parseFaraResult } from "../../supabase/functions/_shared/smsProviders/farapayamak.ts";

const connection = { username: "test-user-not-real", api_key: "test-api-key-not-real", line_number: "50001234" };
const input = { to: "09120000000", text: "test" };
const build = (op: string, fields: Record<string, unknown> = {}) => buildFaraRequest(connection, op, fields);
const payload = (op: string, fields: Record<string, unknown> = {}) => JSON.parse(String(build(op, fields).init.body));
const success = (Value: unknown) => ({ Value, RetStatus: 1, StrRetStatus: "Ok" });

test("fixed HTTPS JSON endpoints and server credentials, no arbitrary route or redirect", () => {
  for (const [operation, path] of [["balance", "GetCredit"], ["base_price", "GetBasePrice"], ["numbers", "GetUserNumbers"]]) {
    const req = build(operation);
    assert.equal(req.url, "https://rest.payamak-panel.com/api/SendSMS/" + path);
    assert.equal(req.init.method, "POST");
    assert.equal(req.init.redirect, "error");
    assert.equal(req.init.credentials, "omit");
    assert.deepEqual(payload(operation), { username: connection.username, password: connection.api_key });
  }
  for (const operation of ["pay", "constructor", "__proto__", "https://outside.invalid"]) assert.throws(() => build(operation), /UNSUPPORTED/);
  assert.throws(() => build("send", { ...input, username: "attacker" }), /INVALID_INPUT/);
  assert.throws(() => build("balance", { api_url: "https://outside.invalid" }), /INVALID_INPUT/);
  assert.throws(() => buildFaraRequest({ username: "a" }, "balance", {}), /CREDENTIALS_REQUIRED/);
});

test("normal, pattern and scheduled pattern preserve exact casing and validate inputs", () => {
  assert.deepEqual(payload("send", { to: "+989120000000", text: "synthetic" }), {
    username: connection.username, password: connection.api_key,
    to: "09120000000", from: connection.line_number, text: "synthetic", isFlash: false,
  });
  assert.equal(build("pattern", { ...input, bodyId: "12345" }).url, "https://rest.payamak-panel.com/api/SendSMS/BaseServiceNumber");
  assert.deepEqual(payload("pattern", { ...input, bodyId: "12345" }), {
    username: connection.username, password: connection.api_key, text: "test", to: "09120000000", bodyId: 12345,
  });
  const future = "2099-12-01 15:20:00";
  assert.equal(build("pattern_schedule", { ...input, bodyId: 12345, scheduleDate: future }).url,
    "https://rest.payamak-panel.com/api/SendSMS/BaseServiceNumberSchedule");
  assert.equal(payload("pattern_schedule", { ...input, bodyId: 12345, scheduleDate: future }).scheduleDate, future);
  for (const scheduleDate of ["2020-03-01 12:00:00", "2099-02-31 12:00:00", "2099-12-01 22:01:00", "2099-12-01T10:00:00Z"])
    assert.throws(() => build("pattern_schedule", { ...input, bodyId: 12345, scheduleDate }), /INVALID_INPUT/);
  assert.throws(() => build("pattern", { ...input, bodyId: 2147483648 }), /INVALID_INPUT/);
  assert.throws(() => build("send", { ...input, to: ["09120000000"] }), /INVALID_INPUT/);
  assert.throws(() => build("send", { ...input, text: "a".repeat(1601) }), /INVALID_INPUT/);
  assert.throws(() => build("send", { ...input, isFlash: "false" }), /INVALID_INPUT/);
  assert.throws(() => build("send", { ...input, from: "https://outside.invalid" }), /INVALID_INPUT/);
});

test("delivery identifiers are strings, SmartSMS supports exact routes and bounded arrays", () => {
  const id = "1234567890123456789";
  assert.equal(payload("delivery", { recID: id }).recID, id);
  assert.throws(() => build("delivery", { recID: Number(id) }), /INVALID_INPUT/);
  const fields = { fromSupportOne: "50001235", fromSupportTwo: "50001236" };
  assert.equal(build("send_smart", { ...input, ...fields }).url, "https://rest.payamak-panel.com/api/SmartSMS/Send");
  assert.equal(build("send_smart_multiple", { ...fields, to: ["09120000000", "09120000001"], text: ["one", "two"] }).url,
    "https://rest.payamak-panel.com/api/SmartSMS/SendMultiple");
  assert.throws(() => build("send_smart_multiple", { ...fields, to: ["09120000000", "09120000001"], text: ["one"] }), /INVALID_INPUT/);
  assert.throws(() => build("send_smart_multiple", { ...fields, to: ["09120000000", "09120000000"], text: ["one", "two"] }), /INVALID_INPUT/);
  assert.equal(payload("delivery_smart", { Id: id }).Id, id);
  assert.deepEqual(payload("delivery_smart_multiple", { Ids: [id] }).Ids, [id]);
  assert.throws(() => build("delivery_smart_multiple", { Ids: Array(21).fill(id) }), /INVALID_INPUT/);
});

test("HTTP success is not application success, unknown sends cannot claim delivery", () => {
  const messageId = "1234567890123456";
  assert.deepEqual(parseFaraResult("pattern", 200, success(messageId)), { ok: true, status: "accepted", messageId });
  assert.deepEqual(parseFaraResult("pattern_schedule", 200, success("1254")), { ok: true, status: "accepted", messageId: "1254" });
  assert.deepEqual(parseFaraResult("send", 200, { Value: "-1", RetStatus: 35, StrRetStatus: connection.api_key }), { ok: false, status: "rejected", code: "-1" });
  assert.equal(parseFaraResult("send", 200, success("2")).ok, false);
  assert.equal(parseFaraResult("send", 200, success("123")).status, "unknown");
  assert.equal(parseFaraResult("send", 200, success(Number("1234567890123456789"))).status, "unknown");
  assert.equal(parseFaraResult("send", 500, success(messageId)).status, "unknown");
  assert.equal(parseFaraResult("send", 408, success(messageId)).status, "unknown");
  assert.equal(parseFaraResult("send", 200, { Value: messageId }).status, "unknown");
  assert.deepEqual(parseFaraResult("delivery", 200, success("1")), { ok: true, status: "provider_status", code: "1" });
});

test("response is reduced to safe receipt, amount or numeric state; no raw provider data", () => {
  assert.deepEqual(parseFaraResult("balance", 200, success("25.5")), { ok: true, status: "ok", entries: { amount: "25.5" } });
  assert.deepEqual(parseFaraResult("numbers", 200, success(["50001234"])), { ok: true, status: "ok", entries: { count: 1 } });
  assert.deepEqual(parseFaraResult("delivery_smart_multiple", 200, success([{ Id: "1234", Status: 1, phone: input.to, token: connection.api_key }])), {
    ok: true, status: "provider_status", entries: [{ messageId: "1234", code: "1" }],
  });
  assert.equal(parseFaraResult("numbers", 200, success([{ token: connection.api_key }])).status, "unknown");
  assert.equal(JSON.stringify(parseFaraResult("send", 200, { Value: connection.api_key, RetStatus: 35, StrRetStatus: input.to })).includes(connection.api_key), false);
});
