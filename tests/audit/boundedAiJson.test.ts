import test from "node:test";
import assert from "node:assert/strict";
import { boundedBusinessJson } from "../../supabase/functions/_shared/boundedBusinessJson.ts";
test("valid request and response are parsed within byte budget", async () => {
  const headers = {"content-type": "application/json"};
  const body = '{"x":"سلام"}';
  assert.deepEqual(await boundedBusinessJson(new Request("https://example.test", {method:"POST", headers, body}), 64), {ok:true,value:{x:"سلام"}});
  assert.deepEqual(await boundedBusinessJson(new Response(body, {headers}), 64), {ok:true,value:{x:"سلام"}});
  assert.deepEqual(await boundedBusinessJson(new Response(body, {headers}), 12), {ok:false,status:413,error:"body_too_large"});
});
test("reject declared size, invalid JSON and non-object response", async () => {
  assert.deepEqual(await boundedBusinessJson(new Response("{}", {headers:{"content-type":"application/json","content-length":"999"}}),64), {ok:false,status:413,error:"body_too_large"});
  for (const body of ["{", "[]", "null"]) {
    assert.deepEqual(await boundedBusinessJson(new Response(body, {headers:{"content-type":"application/json"}}),64), {ok:false,status:400,error:"invalid_body"});
  }
});
