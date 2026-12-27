import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SAFIR_SEND_URL, SAFIR_UPLOAD_URL, SAFIR_BATCH_LIMIT, safirBotId, safirPhone, safirPayload, parseSafirDraft, safirResult, safirFingerprint } from '../../supabase/functions/_shared/baleSafir.ts';

const recipient={phone_number:'09120000000',request_id:'11111111-2222-4333-8444-555555555555'};
const second={phone_number:'989130000000',request_id:'22222222-2222-4333-8444-555555555555'};
const draft=(message_data:unknown,recipients:unknown[]=[recipient])=>({recipients,message_data});
test('Safir fixed documented endpoint, normalization and provider payload',()=>{
  assert.equal(SAFIR_SEND_URL,'https://safir.bale.ai/api/v3/send_message');
  assert.equal(SAFIR_UPLOAD_URL,'https://safir.bale.ai/api/v3/upload_file');
  assert.equal(safirPhone('۰۹۱۲۰۰۰۰۰۰۰'),'989120000000');
  assert.equal(safirPhone('+989120000000'),'989120000000');
  assert.equal(safirPhone('0912-0000000'),null);
  assert.equal(safirBotId('9007199254740992'),null);
  assert.equal(safirBotId('123456'),123456);
  const x=parseSafirDraft(draft({message:{text:'*آزمایشی*',copy_text:'sample',reply_markup:{inline_keyboard:[[{text:'باز کردن',web_app:{url:'https://spark.example.org/miniapp'}}]]}}}))!;
  assert.ok(x);
  assert.deepEqual(safirPayload(123456,x.recipients[0],x.message_data),{request_id:recipient.request_id,bot_id:123456,phone_number:'989120000000',message_data:x.message_data});
});
test('Safir message modes strictly discriminate and reject duplicates, oversized batch and dangerous links',()=>{
  assert.ok(parseSafirDraft(draft({otp_message:{otp:'123456'},is_secure:true})));
  assert.equal(parseSafirDraft(draft({otp_message:{otp:'123456'}},[recipient,second])),null);
  assert.equal(parseSafirDraft(draft({otp_message:{otp:'abc'}})),null);
  assert.equal(parseSafirDraft(draft({message:{text:'hello'},otp_message:{otp:'123456'}})),null);
  assert.equal(parseSafirDraft(draft({message:{text:'hello'}},[recipient,recipient])),null);
  assert.equal(parseSafirDraft(draft({message:{text:'hello'}},Array(SAFIR_BATCH_LIMIT+1).fill(recipient))),null);
  assert.equal(parseSafirDraft(draft({message:{text:'hello',reply_markup:{inline_keyboard:[[{text:'x',url:'javascript:alert(1)'}]]}}})),null);
  assert.equal(parseSafirDraft(draft({message:{text:'hello',reply_markup:{inline_keyboard:[[{text:'x',url:'https://user:pass@example.org'}]]}}})),null);
  assert.equal(parseSafirDraft(draft({template_message:{template_id:'test',text_fields:JSON.parse('{"__proto__":"bad"}')}})),null);
  assert.ok(parseSafirDraft(draft({template_message:{template_id:'test',text_fields:{name:'example'}}},[recipient,second])));
  assert.ok(parseSafirDraft(draft({message:{file_id:'valid-media-id'}})));
});
test('Provider responses only reflect fixed status/code and identifier, never raw errors, phone, message or credential',()=>{
  assert.deepEqual(safirResult({message_id:recipient.request_id,error_data:null},200,'send'),{state:'sent',provider_id:recipient.request_id});
  assert.deepEqual(safirResult({file_id:'test-media-id'},200,'upload'),{state:'uploaded',provider_id:'test-media-id'});
  assert.deepEqual(safirResult({error_data:[{code:20,phone_number:'secret',description:'credential'}]},200,'send'),{state:'rejected',provider_code:20});
  assert.deepEqual(safirResult({error_data:[{code:2,description:'secret'}]},500,'send'),{state:'uncertain',provider_code:2});
  assert.deepEqual(safirResult({message_id:'<script>secret</script>'},200,'send'),{state:'uncertain'});
});
test('Stable keyed fingerprints distinguish actor, revision and payload',async()=>{
  const data={actor:'test',revision:2,payload:{text:'synthetic'}};
  const a=await safirFingerprint('synthetic-only-key-1',data);
  assert.match(a,/^[0-9a-f]{64}$/);
  assert.equal(a,await safirFingerprint('synthetic-only-key-1',data));
  assert.notEqual(a,await safirFingerprint('synthetic-only-key-1',{...data,revision:3}));
  assert.notEqual(a,await safirFingerprint('synthetic-only-key-2',data));
});
test('Safir route has full-admin authentication, AAL2, explicit send and fixed scan-before-upload; DB uses Vault and restricted RPCs',()=>{
  const edge=readFileSync('supabase/functions/bale-safir-admin/index.ts','utf8');
  assert.match(edge,/requireFullAuthAccess\(req,true\)/);assert.match(edge,/is_current_security_admin/);
  assert.match(edge,/MFA_REQUIRED/);assert.match(edge,/p\.confirm!==true/);assert.match(edge,/redirect:"error"/);
  assert.ok(edge.indexOf('scanDocument(bytes,ext,false')<edge.indexOf('providerCall("upload",key,form)'));
  assert.ok(edge.indexOf('spark_safir_claim_service')<edge.indexOf('providerCall("send",key'));
  assert.ok(!edge.includes('console.log(')&&!edge.includes('console.error('));
  const sql=readFileSync('supabase/migrations/20261228011500_bale_safir.sql','utf8');
  assert.match(sql,/vault\.create_secret/);assert.match(sql,/vault\.decrypted_secrets/);
  assert.match(sql,/REVOKE ALL ON SCHEMA spark_safir FROM PUBLIC, anon, authenticated, service_role/);
  assert.match(sql,/FOR UPDATE/);assert.match(sql,/GRANT EXECUTE ON FUNCTION public\.spark_safir_claim_service\(uuid,text,bigint,jsonb,text\) TO service_role/);
});
