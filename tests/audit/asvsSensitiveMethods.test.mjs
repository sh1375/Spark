import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transform } from 'esbuild';
import vm from 'node:vm';
import { withCors } from '../../supabase/functions/_shared/cors.ts';

const endpoints=["bale-link-generate","telegram-link-generate","send-daily-meetings","phone-orphan-repair","send-bale-message"];
for(const name of endpoints)test(name+': disallowed methods fail before auth or service calls',async()=>{
 const source=readFileSync('supabase/functions/'+name+'/index.ts','utf8');
 // Remove only imports; run the actual handler in an isolated VM.
 const src=source.replace(/^import\s+(?:[\s\S]*?\s+from\s+)?['"][^'"]+['"];?\s*$/gm,'');
 const {code}=await transform(src,{loader:'ts'});
 let handler, authCalls=0, serviceCalls=0;
 const deny=()=>{authCalls++;throw new Error('auth must not run')};
 const service=()=>{serviceCalls++;throw new Error('service must not run')};
 vm.runInNewContext(code,{
  Request,Response,URL,console,
  withCors:fn=>withCors(fn,key=>key==='SPARK_ALLOWED_ORIGINS'?'https://spark.test':undefined),
  corsHeaders:{'Access-Control-Allow-Methods':'POST, OPTIONS'},
  Deno:{serve:fn=>handler=fn,env:{get:()=> 'synthetic'}},
  requireFullAuthAccess:deny,authorize:deny,createClient:service,adminClient:service,fetch:service
 });
 assert.equal(typeof handler,'function');
 for(const method of ['GET','HEAD','PUT','PATCH','DELETE']){
  const response=await handler(new Request('https://spark.test/function',{method,headers:{Authorization:'Bearer synthetic'}}));
  assert.equal(response.status,405,method);
  assert.equal(response.headers.get('allow'),'POST, OPTIONS');
 }
 const preflight=await handler(new Request('https://spark.test/function',{method:'OPTIONS',headers:{Origin:'https://spark.test'}}));
 assert.equal(preflight.status,200);assert.equal(preflight.headers.get('access-control-allow-methods'),'POST, OPTIONS');
 assert.equal(authCalls,0);assert.equal(serviceCalls,0);
});
