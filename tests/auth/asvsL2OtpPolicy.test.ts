import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash, createHmac, pbkdf2Sync } from "node:crypto";
import { test } from "node:test";
import { hashStoredOtp, cappedOtpExpiry, OTP_PBKDF2_ITERATIONS, randomUnusableOtpDigest } from "../../supabase/functions/_shared/otpPasswordHash.ts";
import { allowedOutboundOrigin } from "../../supabase/functions/_shared/outboundOriginPolicy.ts";
import { allowedSmsOrigin } from "../../supabase/functions/_shared/smsTransport.ts";
import { isContextPassword } from "../../supabase/functions/_shared/contextPasswords.ts";

const challenge = "d5777361-8c03-4c64-98b7-dcac5cee1427";
const other = "4db8bdbc-3e89-492a-bdda-8bec98396e6c";
const pepper = "synthetic-otp-test-secret-only-not-production";
const context = "synthetic|phone";
test("KDF matches an independent implementation and is bound to challenge and context", async () => {
  const salt = createHash("sha256").update(JSON.stringify(["spark-otp-pbkdf2-v1", challenge, context])).digest();
  const material = createHmac("sha256", pepper).update(JSON.stringify(["spark-otp-pbkdf2-v1", context, "123456"])).digest();
  const expected = pbkdf2Sync(material, salt, OTP_PBKDF2_ITERATIONS, 32, "sha256").toString("hex");
  const actual = await hashStoredOtp(pepper, challenge, context, "123456");
  assert.equal(actual, expected);
  assert.notEqual(await hashStoredOtp(pepper, other, context, "123456"), actual);
  assert.notEqual(await hashStoredOtp(pepper, challenge, context + "|other", "123456"), actual);
  assert.notEqual(await hashStoredOtp(pepper, challenge, context, "654321"), actual);
  await assert.rejects(() => hashStoredOtp(pepper, "not-a-random-challenge", context, "123456"));
  await assert.rejects(() => hashStoredOtp(pepper, challenge, context, "12345"));
  assert.match(randomUnusableOtpDigest(), /^[a-f0-9]{64}$/);
});
test("OTP expires no later than ten minutes and existing shorter expiry is preserved", () => {
  const now = Date.parse("2030-01-01T00:00:00Z");
  assert.equal(cappedOtpExpiry("2030-01-01T01:00:00Z", now), "2030-01-01T00:10:00.000Z");
  assert.equal(cappedOtpExpiry("2030-01-01T00:02:00Z", now), "2030-01-01T00:02:00.000Z");
  assert.throws(() => cappedOtpExpiry("2030-01-01T00:00:00Z", now));
  assert.throws(() => cappedOtpExpiry("bad", now));
});
test("external destinations require an exact preconfigured HTTPS origin", () => {
  assert.equal(allowedOutboundOrigin("https://example.test/", "https://example.test").origin, "https://example.test");
  for (const bad of ["http://example.test", "https://example.test:444", "https://x.example.test", "https://evil.test", "https://example.test/x", "https://example.test/?x=1", "https://u:p@example.test", "https://example.test/#x"]) {
    assert.throws(() => allowedOutboundOrigin(bad, "https://example.test"), bad);
  }
  assert.throws(() => allowedOutboundOrigin("https://example.test", ""));
  assert.throws(() => allowedOutboundOrigin("https://example.test", "https://*.test"));
});
test("organization password words and obvious variants are rejected", () => {
  for (const weak of ["Spark2026!", "ShahrMeeting2026!", "بانک شهر۱۴۰۵", "۱۴۰۵اسپارک"]) assert.ok(isContextPassword(weak), weak);
  assert.equal(isContextPassword("spark-synthetic-not-a-real-credential-20261225"), false);
});
test("issuance and verification use the coordinated KDF and retain rate boundaries", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  const req = read("supabase/functions/request-phone-login-otp-v2/index.ts");
  const verify = read("supabase/functions/verify-phone-login-otp-v2/index.ts");
  assert.match(req, /hashStoredOtp\(config\.pepper, challengeId,/);
  assert.ok(verify.indexOf("const otpHash = await hashStoredOtp(") > verify.indexOf("if (!shortRateLimit.allowed)"));
  const reg = read("supabase/functions/verify-public-registration-otp/index.ts");
  assert.ok(reg.indexOf("const otpHash = await hashOtp(") > reg.indexOf("if (rate?.allowed !== true)"));
  assert.match(read("supabase/functions/request-public-registration-otp/index.ts"), /Math\.min\(configuredTtl, 600\)/);
  assert.match(read("supabase/functions/unified-recovery/index.ts"), /Math\.min\(configuredOtpTtl, 600\)/);
  assert.match(read("supabase/functions/custom-mfa/index.ts"), /expires_at: expiresAt/);
  assert.match(read("deploy/spark-cli/lib/install-platform-b.sh"), /base-uri 'none'/);
});

test("SMS sender cannot transmit credentials or messages to unapproved origins", () => {
  assert.ok(allowedSmsOrigin("https://api.sms.ir/v1/send/likeToLike"));
  assert.ok(allowedSmsOrigin("https://rahyabbulk.ir:8443/path"));
  assert.ok(allowedSmsOrigin("https://bank-sms.example/path", "https://bank-sms.example"));
  for (const bad of ["http://api.sms.ir/x", "https://api.sms.ir.evil.test/x", "https://api.sms.ir:444/x", "https://u:p@api.sms.ir/x", "https://api.sms.ir/x#frag", "https://bank-sms.example/path"]) assert.equal(allowedSmsOrigin(bad), false, bad);
});
