import test from "node:test";
import assert from "node:assert/strict";
import { normalizeLevel2, normalizeLevel3 } from "../../supabase/functions/_shared/cspReportPrivacy.ts";

test("CSP2 does not persist sensitive URL components or nonce and script sample", () => {
  const report = normalizeLevel2({
    "document-uri": "https://user:password@example.test/private-token?custom=secret#fragment",
    "blocked-uri": "https://other.test/query?auth=secret",
    "violated-directive": "script-src 'nonce-supersecret'",
    "original-policy": "script-src 'nonce-supersecret'",
    "script-sample": "secret=credentials",
    unknown: { token: "secret" },
  });
  assert.equal(report.document_uri, "https://example.test");
  assert.equal(report.blocked_uri, "https://other.test");
  assert.equal(report.violated_directive, "script-src");
  assert.equal(report.original_policy, null);
  assert.doesNotMatch(JSON.stringify(report), /password|private-token|secret|fragment|credentials/);
});
test("CSP3 discards arbitrary source schemes or untrusted fields", () => {
  const report = normalizeLevel3({
    documentURL: "https://app.test/path?unknown=secret",
    blockedURL: "data:text/html,private",
    effectiveDirective: "connect-src",
    sourceFile: "javascript:secret",
    disposition: "injected",
    lineNumber: 2147483648,
  });
  assert.equal(report.document_uri,"https://app.test");
  assert.equal(report.blocked_uri,null);
  assert.equal(report.source_file,null);
  assert.equal(report.effective_directive,"connect-src");
  assert.equal(report.disposition,null);
  assert.equal(report.line_number,null);
});
