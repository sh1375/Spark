import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { transform } from 'esbuild';
import vm from 'node:vm';
import { withCors } from '../../supabase/functions/_shared/cors.ts';

const stripImports=source=>source.replace(/^import\s+(?:[\s\S]*?\s+from\s+)?['"][^'"]+['"];?\s*$/gm,'');
for(const [path,name] of [['send-sms/handler.ts','handleSendSms'],['rahyab-sms/handler.ts','handleRahyab']])test(name+' rejects unsafe methods before auth and service',async()=>{
 const source=stripImports(readFileSync('supabase/functions/'+path,'utf8')).replace('export async function '+name,'globalThis.handler = async function '+name);
 const {code}=await transform(source,{loader:'ts'});
 let calls=0;
 const deny=()=>{calls++;throw Error('must not reach auth or service')};
 const sandbox={Request,Response,URL,console,Deno:{env:{get:deny}},createClient:deny,requireFullAuthAccess:deny,fetch:deny};
 vm.runInNewContext(code,sandbox);
 for(const method of ['GET','HEAD','PUT','PATCH','DELETE']){
  const res=await sandbox.handler(new Request('https://spark.test/function',{method,headers:{Authorization:'Bearer synthetic'}}));
  assert.equal(res.status,405);assert.equal(res.headers.get('allow'),'POST, OPTIONS');
 }
 const preflight=await sandbox.handler(new Request('https://spark.test/function',{method:'OPTIONS'}));
 assert.equal(preflight.status,200);assert.equal(preflight.headers.get('access-control-allow-methods'),'POST, OPTIONS');
 assert.equal(calls,0);
});
test('PWA GET reads existing public config but cannot provision keys',async()=>{
 const source=stripImports(readFileSync('supabase/functions/pwa-push-config/index.ts','utf8'));
 const {code}=await transform(source,{loader:'ts'});
 let handler,configured=true,privileged=0;
 const service={rpc:async()=>{privileged++;return{data:null,error:{message:'fixture'}}}};
 vm.runInNewContext(code,{URL,Request,Response,console,
  withCors:fn=>withCors(fn,()=>undefined),
  Deno:{serve:fn=>handler=fn,env:{get:()=> 'synthetic'}},
  createClient:()=>{privileged++;return service;},
  requireFullAuthAccess:async()=>({ok:true,userClient:{rpc:async()=>({data:configured?{publicKey:'fixture-public'}:{configured:false},error:null})}}),
  webpush:{generateVAPIDKeys:()=>{throw Error('must not generate keys')}}
 });
 const existing=await handler(new Request('https://spark.test/function',{method:'GET'}));
 assert.equal(existing.status,200);assert.deepEqual(await existing.json(),{publicKey:'fixture-public'});
 configured=false;
 const absent=await handler(new Request('https://spark.test/function',{method:'GET'}));
 assert.equal(absent.status,405);assert.equal(absent.headers.get('allow'),'POST, OPTIONS');assert.equal(privileged,0);
 const post=await handler(new Request('https://spark.test/function',{method:'POST'}));
 assert.equal(post.status,500);assert.ok(privileged>0,'POST retains existing provisioning route');
});
