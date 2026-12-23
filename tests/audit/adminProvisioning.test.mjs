import { validPassword, bootstrapPassword } from "../../supabase/functions/_shared/passwordPolicy.ts";
import { withCors } from "../../supabase/functions/_shared/cors.ts";
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {transform} from 'esbuild';
const src=fs.readFileSync('supabase/functions/admin-users/index.ts','utf8').replace(/^import.*$/gm,'');
const {code}=await transform(src,{loader:'ts'});
async function invoke({verifyFailure=false,missing=false,hireFailure=false,lookupFailure=false,activation=false,ready=true,dbReady=true,credential="fixture-password"}={}){
 let handler,creates=0,verifies=0,deletes=0;
 const client={async rpc(name){assert.equal(name,"spark_import_activation_ready");return {data:dbReady};},from(table){
  if(table==='audit_log')return {async insert(){return {error:null};}};
  let fields='',column='';
  const q={select(s){fields=s;return q;},eq(k){column=k;return q;},update(){return q;},
    async maybeSingle(){
      if(fields.includes('is_admin'))return {data:{is_admin:true,is_active:true},error:null};
      if(fields.includes('registration_source')){
        verifies++;if(verifyFailure&&verifies===1)return {data:null,error:{message:'fixture'}};
        return {data:missing?null:{user_id:'new-user',registration_source:'admin_created',account_status:'ACTIVE'},error:null};
      }
      return {data:null,error:lookupFailure&&column==='normalized_username'?{message:'fixture'}:null};
    },
    then(resolve){return Promise.resolve({error:hireFailure?{message:'fixture'}:null}).then(resolve);}
  };return q;
 },auth:{admin:{async createUser(params){creates++;
   if(activation){
    assert.equal(params.app_metadata.spark_pending_activation,true);
    assert.match(params.password,/^[a-f0-9]{64}$/);
   } else assert.equal(params.password,credential);
   return {data:{user:{id:'new-user'}},error:null};},async deleteUser(){deletes++;}}}};
 vm.runInNewContext(code,{ withCors, validPassword, bootstrapPassword, crypto, Request,Response,URL,console,createClient:()=>client,normalizeIranPhone:()=> '989123456789',
 Deno:{env:{get:key=>key==='IMPORT_PHONE_ACTIVATION_READY'?String(ready):'fixture'},serve:f=>handler=f},requireFullAuthAccess:async()=>({ok:true,userId:'admin'}),recordAccessDenial:async()=>{},deniedResponse:()=>new Response('{}',{status:403})});
 const response=await handler(new Request('https://fixture.invalid/admin-users/create',{method:'POST',body:JSON.stringify({email:'fixture@example.invalid',...(activation?{activate_by_phone:true}:{password:credential}),profile:{username:'fixture',phone:'09123456789',hire_date:'2024-01-01'}})}));
 return {status:response.status,body:await response.json(),creates,verifies,deletes};
}
test('transient profile read failure retries verification of the same identity, never creates or deletes another',async()=>{
 const result=await invoke({verifyFailure:true});assert.equal(result.status,200);assert.equal(result.creates,1);assert.equal(result.verifies,2);assert.equal(result.deletes,0);
});
test('unconfirmed profile is preserved and reported for reconciliation',async()=>{
 const result=await invoke({missing:true});assert.equal(result.status,500);assert.equal(result.body.code,'PROFILE_NOT_FOUND');assert.equal(result.creates,1);assert.equal(result.deletes,0);
});
test('failed metadata write cannot be reported as complete provisioning',async()=>{
 const result=await invoke({hireFailure:true});assert.equal(result.status,500);assert.equal(result.body.code,'PROFILE_METADATA_UPDATE_FAILED');assert.equal(result.deletes,0);
});
test('failed duplicate lookup prevents creation',async()=>{
 const result=await invoke({lookupFailure:true});assert.equal(result.status,503);assert.equal(result.creates,0);
});
test('Import needs a prepared activation service and returns no credential', async()=>{
 const result=await invoke({activation:true});
 assert.equal(result.status,200);
 assert.doesNotMatch(JSON.stringify(result.body),/[a-f0-9]{64}|password/i);
 assert.equal((await invoke({activation:true,ready:false})).creates,0);
 assert.equal((await invoke({activation:true,dbReady:false})).creates,0);
});
test('Admin creation preserves spaces and enforces length', async()=>{
 assert.equal((await invoke({credential:'  سلام  '})).status,200);
 assert.equal((await invoke({credential:'1234567'})).creates,0);
});
