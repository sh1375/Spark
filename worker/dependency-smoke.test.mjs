import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';

// No live Supabase service or actual credentials: all requests are intercepted
// before the worker SDK is constructed, and the URL is reserved/invalid.
test('avatar worker image conversion and storage paths work with installed dependencies',async()=>{
 const png=await sharp({create:{width:64,height:48,channels:3,background:{r:10,g:80,b:150}}}).png().toBuffer();
 const originalFetch=globalThis.fetch;
 const savedUrl=process.env.SUPABASE_URL, savedKey=process.env.SUPABASE_SERVICE_ROLE_KEY;
 const seen=[];
 process.env.SUPABASE_URL='https://spark-worker-test.invalid';
 process.env.SUPABASE_SERVICE_ROLE_KEY='synthetic-worker-key';
 globalThis.fetch=async (input,init)=>{
  const raw=typeof input==='string'?input:input instanceof URL?input.href:input.url;
  const url=new URL(raw);
  assert.equal(url.origin,'https://spark-worker-test.invalid');
  const method=init?.method??(input instanceof Request?input.method:'GET');
  seen.push({path:url.pathname,method});
  if(method==='GET')return new Response(png,{status:200,headers:{'Content-Type':'image/png'}});
  if(method==='POST')return Response.json({Key:'avatars/synthetic-user/synthetic-job.webp'},{status:200});
  throw new Error('unexpected worker request');
 };
 try{
  const {processImage,downloadQuarantineFile,uploadOutput,MAX_FILE_SIZE,OUTPUT_SIZE}=await import('./index.js');
  const downloaded=await downloadQuarantineFile('synthetic-user/source.png');
  assert.deepEqual(downloaded,png);
  const output=await processImage(downloaded);
  const meta=await sharp(output).metadata();
  assert.equal(meta.format,'webp');
  assert.equal(meta.width,OUTPUT_SIZE);
  assert.equal(meta.height,OUTPUT_SIZE);
  await assert.rejects(processImage(Buffer.alloc(MAX_FILE_SIZE+1)),/limit/);
  assert.equal(await uploadOutput('synthetic-user','synthetic-job',output),'synthetic-user/synthetic-job.webp');
  assert.ok(seen.some(v=>v.method==='GET'&&v.path.includes('avatar-quarantine')));
  assert.ok(seen.some(v=>v.method==='POST'&&v.path.includes('avatars')));
 }finally{
  globalThis.fetch=originalFetch;
  if(savedUrl===undefined)delete process.env.SUPABASE_URL;else process.env.SUPABASE_URL=savedUrl;
  if(savedKey===undefined)delete process.env.SUPABASE_SERVICE_ROLE_KEY;else process.env.SUPABASE_SERVICE_ROLE_KEY=savedKey;
 }
});
