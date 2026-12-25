import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { businessMetadata, inspectBusinessAttachment, readBusinessBytes, type ScanProvider } from "../../supabase/functions/_shared/businessAttachmentScan.ts";
const bytes=new TextEncoder().encode("synthetic approved text");
test("business file metadata and actual streaming size are bounded",async()=>{
  assert.equal(businessMetadata("fixture.zip","application/zip",10).ok,true);
  assert.equal(businessMetadata("fixture.exe","application/octet-stream",10).ok,false);
  assert.equal(businessMetadata("fixture.pdf","application/pdf",50*1024*1024+1).ok,false);
  assert.equal(businessMetadata("fixture.pdf","text/plain",10).ok,false);
  const req=new Request("https://fixture.invalid",{method:"POST",body:bytes});
  assert.deepEqual(await readBusinessBytes(req,bytes.length),bytes);
  const excess=new Request("https://fixture.invalid",{method:"POST",body:bytes,headers:{"content-length":"1"}});
  assert.equal(await readBusinessBytes(excess,1),null);
});
test("scanner decision handling is fail closed (mock verdict only)", async()=>{
  const clean={status:"clean" as const,sha256:"fixture",engine:"ClamAV 1.4.7",daily:1,main:1,bytecode:1,timestamp:1,encrypted:false};
  for(const [result,expected] of [
    ["unavailable",503],["busy",429],["reject",415],[{status:"rejected",code:"MALWARE"},422],[{status:"rejected",code:"FORMAT"},415]
  ] as const){
    const provider=(async()=>result) as ScanProvider;
    const outcome=await inspectBusinessAttachment(bytes,"txt","text/plain",1000,provider);
    assert.equal(outcome.ok,false);
    if(!outcome.ok) assert.equal(outcome.status,expected);
  }
  let called=false;
  const provider:ScanProvider=async(data,ext,locked)=>{called=true;assert.deepEqual(data,bytes);assert.equal(ext,"txt");assert.equal(locked,false);return clean;};
  assert.deepEqual(await inspectBusinessAttachment(bytes,"txt","text/plain",1000,provider),{ok:true});
  assert.equal(called,true);
  called=false;
  assert.equal((await inspectBusinessAttachment(bytes,"pdf","application/pdf",1000,provider)).ok,false);
  assert.equal(called,false);
});
test("new upload route keeps authorization and scanner ahead of private write; direct RLS constrained",()=>{
  const read=(p:string)=>readFileSync(p,"utf8");
  const task=read("supabase/functions/task-attachment-upload/index.ts");
  assert.ok(task.indexOf("requireFullAuthAccess(req)")<task.indexOf("await readBusinessBytes"));
  assert.ok(task.indexOf("await inspectBusinessAttachment")<task.indexOf('.upload(path,bytes'));
  assert.ok(task.indexOf("if(!verdict.ok)")<task.indexOf('.upload(path,bytes'));
  assert.match(task,/auth\.userClient\.from\("task_attachments"\)\.insert/);
  const min=read("supabase/functions/minutes-attachment-upload/index.ts");
  assert.ok(min.indexOf("spark_minutes_attachment_preflight_v1")<min.indexOf("await inspectBusinessAttachment"));
  assert.ok(min.indexOf("if(!scanned.ok)")<min.indexOf('"begin_minutes_attachment_upload"'));
  const migration=read("supabase/migrations/20261225150000_task_attachment_server_admission.sql");
  assert.match(migration,/AS RESTRICTIVE\s+FOR INSERT TO anon, authenticated/);
  assert.match(migration,/AS RESTRICTIVE\s+FOR UPDATE TO anon, authenticated/);
  assert.doesNotMatch(migration,/DROP POLICY/);
  const ui=read("src/components/Tasks/ActionCapabilitiesPanel.tsx");
  assert.match(ui,/functions\/v1\/task-attachment-upload/);
  assert.doesNotMatch(ui,/\.from\('task-attachments'\)\.upload/);
});
