import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { boundedMultipart } from "../../supabase/functions/_shared/boundedMultipart.ts";
import { avatarDimensions } from "../../supabase/functions/_shared/avatarDimensions.ts";
import { validateMinutesPayload } from "../../supabase/functions/_shared/minutesPayload.ts";
const encode=(value:string)=>new TextEncoder().encode(value);
test("multipart actual stream is bounded without trusting Content-Length", async()=>{
  const body=new FormData(); body.append("file",new Blob(["hello"],{type:"text/plain"}),"fixture.txt");
  const small=await boundedMultipart(new Request("https://fixture.invalid",{method:"POST",body}),2048);
  assert.equal(small.ok,true);
  if(small.ok) assert.equal(await (small.form.get("file") as File).text(),"hello");
  for(const headers of [
    {"content-type":"multipart/form-data; boundary=fixture"},
    {"content-type":"multipart/form-data; boundary=fixture","content-length":"16"}
  ]) {
    let count=0;
    const stream=new ReadableStream<Uint8Array>({pull(controller){count++; controller.enqueue(new Uint8Array(64)); if(count===20)controller.close();}});
    const req=new Request("https://fixture.invalid",{method:"POST",headers,body:stream,duplex:"half"} as RequestInit);
    assert.deepEqual(await boundedMultipart(req,128),{ok:false,status:413});
    assert.ok(count<20,"oversized stream fully consumed");
  }
  assert.deepEqual(await boundedMultipart(new Request("https://fixture.invalid",{method:"POST",body:"x",headers:{"content-type":"text/plain"}}),128),{ok:false,status:415});
});
test("avatar dimensions are obtained before pixel decoding",()=>{
  const png=new Uint8Array(33), pv=new DataView(png.buffer);
  pv.setUint32(8,13); pv.setUint32(12,0x49484452); pv.setUint32(16,8193); pv.setUint32(20,8193);
  assert.deepEqual(avatarDimensions(png,"png"),[8193,8193]);
  const jpg=Uint8Array.from([255,216,255,192,0,8,8,0,32,0,16,1,255,217]);
  assert.deepEqual(avatarDimensions(jpg,"jpg"),[16,32]);
  const webp=new Uint8Array(30),wv=new DataView(webp.buffer);
  wv.setUint32(4,22,true);wv.setUint32(12,0x56503858);wv.setUint32(16,10,true);webp[24]=15;webp[27]=31;
  assert.deepEqual(avatarDimensions(webp,"webp"),[16,32]);
  assert.equal(avatarDimensions(new Uint8Array(8),"jpg"),null);
  const avatar=readFileSync("supabase/functions/avatar-upload/index.ts","utf8");
  assert.ok(avatar.indexOf("const dimensions = avatarDimensions")<avatar.indexOf("processImage(bytes)",avatar.indexOf("const dimensions = avatarDimensions")));
  assert.doesNotMatch(avatar,/req\.formData\(/);
});
test("minutes rejects fake MIME and unsafe content before pending row",()=>{
  assert.equal(validateMinutesPayload("fixture.pdf","application/pdf","application/pdf",encode("%PDF-1.7\n")),true);
  assert.equal(validateMinutesPayload("fake.pdf","application/pdf","application/pdf",encode("MZ executable")),false);
  assert.equal(validateMinutesPayload("fixture.pdf","text/plain","text/plain",encode("%PDF-1.7\n")),false);
  assert.equal(validateMinutesPayload("fixture.txt","text/plain","text/plain",encode("آزمون\n")),true);
  assert.equal(validateMinutesPayload("fixture.txt","text/plain","text/plain",Uint8Array.from([255,254,1])),false);
  assert.equal(validateMinutesPayload("fixture.exe.pdf","application/pdf","application/pdf",encode("%PDF-1.7")),false);
  const edge=readFileSync("supabase/functions/minutes-attachment-upload/index.ts","utf8");
  assert.ok(edge.indexOf("if (!validateMinutesPayload")<edge.indexOf('"begin_minutes_attachment_upload"'));
  assert.ok(edge.indexOf("if (!validateMinutesPayload")<edge.indexOf(".upload(storage_path, file"));
});

import { taskFileMetadata } from "../../src/lib/taskAttachmentValidation.ts";
test("task client selects canonical supported types and caps size",()=>{
  assert.deepEqual(taskFileMetadata({name:"fixture.zip",type:"application/x-zip-compressed",size:9}),{ok:true,mime:"application/zip"});
  assert.deepEqual(taskFileMetadata({name:"fixture.xlsx",type:"",size:9}),{ok:true,mime:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
  assert.equal(taskFileMetadata({name:"fixture.exe",type:"application/octet-stream",size:9}).ok,false);
  assert.equal(taskFileMetadata({name:"fixture.pdf",type:"application/pdf",size:50*1024*1024+1}).ok,false);
});
