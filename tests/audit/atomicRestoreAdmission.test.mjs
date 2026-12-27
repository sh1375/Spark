import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync(new URL("../../supabase/functions/restore-backup/index.ts", import.meta.url), "utf8");
const panel = readFileSync(new URL("../../src/components/BackupPanel.tsx", import.meta.url), "utf8");
test("application restore admits one bounded table before the first write", () => {
  const handler = source.slice(source.indexOf("Deno.serve"));
  const validation = handler.indexOf('payload.strategy === "replace" || Object.keys(tables).length !== 1');
  const limit = handler.indexOf("totalRows > MAX_ATOMIC_RESTORE_ROWS");
  const mutation = handler.indexOf("await restoreTable");
  assert.ok(validation >= 0 && limit > validation && mutation > limit);
  assert.match(source, /MAX_ATOMIC_RESTORE_ROWS = 1000/);
  assert.match(panel, /selected.size !== 1/);
});
test("one table restore is one atomic upsert without fallback and skips prevent writes", () => {
  const body = source.slice(source.indexOf("async function restoreTable"), source.indexOf("Deno.serve"));
  assert.equal((body.match(/\.upsert\(/g) ?? []).length, 1);
  assert.ok(body.indexOf("if (skipped.length)") < body.indexOf(".upsert("));
  assert.doesNotMatch(body, /BATCH_SIZE|\.upsert\(row,/);
  assert.match(body, /RESTORE_OUTCOME_UNKNOWN/);
});
