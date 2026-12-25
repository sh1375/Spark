import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import vm from 'node:vm';
import {transform} from 'esbuild';
import {withCors} from '../../supabase/functions/_shared/cors.ts';
import {dispatchLocalSms} from '../../supabase/functions/_shared/localSms.ts';
import {dashboardSummary,dashboardDecisions} from '../../supabase/functions/management-dashboard/response.ts';

const origins='https://shahrmeeting.ir,https://org.invalid:8443,http://192.0.2.1';
const read=k=>({SPARK_ALLOWED_ORIGINS:origins,PHONE_LOGIN_ALLOWED_ORIGINS:'same-origin'})[k];
async function load(name, authorized=false, accessCalls=[]) {
  const codeFor=async path=>(await transform(readFileSync('supabase/functions/'+path+'.ts','utf8')
    .replace(/^import\s+(?:(?!;)[\s\S])*?;\s*/gm,'').replace(/^export /gm,''),{loader:'ts'})).code;
  let handler;
  const context={Request,Response,URL,console,TextEncoder,
    withCors:fn=>withCors(fn,read),Deno:{serve:fn=>handler=fn,env:{get:read}},
    requireFullAuthAccess:async()=>({ok:name==='management-dashboard'||authorized,userId:'fixture',userClient:{rpc:async(rpcName)=>{accessCalls.push(rpcName);return {data:authorized};}}}),
    deniedResponse:()=>new Response(null,{status:403}),
    dashboardSummary,dashboardDecisions,
    createClient:()=>({rpc:async()=>({data:{stats:{total_tasks:7,internal_only:'synthetic'},internal_only:'synthetic'}})})};
  if(name==='send-sms') vm.runInNewContext(await codeFor(name+'/handler'),context);
  vm.runInNewContext(await codeFor(name+'/index'),context);
  return handler;
}
function request(origin,method='OPTIONS'){
  const headers={'x-forwarded-host':'evil.invalid',host:'evil.invalid'};
  if(origin!==undefined)headers.origin=origin;
  return new Request('http://edge:9000/dashboard',{method,headers});
}
for(const name of ['management-dashboard','session-management','admin-users','custom-mfa','send-sms','unified-recovery','spark-health']){
  test(name+' preflight behind internal gateway',async()=>{
    const handler=await load(name);
    for(const origin of [...origins.split(','),undefined]){
      const res=await handler(request(origin));
      assert.equal(res.status,200);
      assert.equal(res.headers.get('access-control-allow-origin'),origin??null);
    }
    for(const origin of ['null','https://evil.invalid','http://edge:9000','https://org.invalid']){
      for(const method of ['OPTIONS','POST'])assert.equal((await handler(request(origin,method))).status,403);
    }
  });
}
test('Dashboard POST still evaluates its access RPC with and without Origin',async()=>{
  for(const allowed of [true,false]){
    const calls=[];
    const handler=await load('management-dashboard',allowed,calls);
    for(const origin of [undefined,origins.split(',')[0]]) {
      const response=await handler(request(origin,'POST'));
      assert.equal(response.status,allowed?200:403);
      if(allowed) {
        const {data}=await response.json();
        assert.equal(data.stats.total_tasks,7);
        assert.equal(Object.hasOwn(data,'internal_only'),false);
        assert.equal(Object.hasOwn(data.stats,'internal_only'),false);
      }
    }
    assert.deepEqual(calls,['has_management_dashboard_access_v2','has_management_dashboard_access_v2']);
  }
});
test('Universal install and upgrade stage only validated operator origins',()=>{
  const script=`set -e
    source deploy/spark-cli/lib/core.sh
    CONFIG_DIR=$(mktemp -d)
    trap 'rm -rf "$CONFIG_DIR"' EXIT
    SUPABASE_ROOT="$CONFIG_DIR"
    mkdir "$CONFIG_DIR/main"
    echo PHONE_LOGIN_ALLOWED_ORIGINS=same-origin >"$CONFIG_DIR/.env"
    spark_stage_origins "$CONFIG_DIR"
    spark_verify_origins "$CONFIG_DIR"
    cat "$CONFIG_DIR/main/browser-origins"
    echo '*' >"$CONFIG_DIR/main/browser-origins"
    if spark_verify_origins "$CONFIG_DIR"; then exit 1; fi`;
  const run=value=>execFileSync('bash',['-c',script],{env:{PATH:process.env.PATH,SPARK_ALLOWED_ORIGINS:value},stdio:'pipe'}).toString().trim();
  assert.equal(run(origins),origins);
  for(const invalid of ['*','null','https://org.invalid/path','https://fake@org.invalid'])assert.throws(()=>run(invalid));
});
test('local SMS preserves authorization, rejects aborted dispatch and never uses gateway HTTP',async()=>{
  const fn=async req=>Response.json({body:await req.json(),auth:req.headers.get('authorization')});
  const init={method:'POST',headers:{authorization:'synthetic'},body:'{"mode":"test"}'};
  const res=await dispatchLocalSms(fn,init);
  assert.deepEqual(await res.json(),{body:{mode:'test'},auth:'synthetic'});
  assert.throws(()=>dispatchLocalSms(fn,{...init,signal:AbortSignal.abort()}));
  assert.equal((await (await load('send-sms'))(request(undefined,'POST'))).status,401);
});
test('router injects mounted configuration into new workers, overriding stale container settings',async()=>{
  let handler;
  const {code}=await transform(readFileSync('deploy/spark-cli/edge-main/index.ts','utf8'),{loader:'ts'});
  const Deno={readTextFileSync:path=>{
    assert.equal(path,'/home/deno/functions/main/browser-origins');
    return origins+'\n';
  },serve:fn=>handler=fn,env:{get:read,toObject:()=>({SPARK_ALLOWED_ORIGINS:'https://stale.invalid'})}};
  const EdgeRuntime={userWorkers:{create:async({envVars})=>({
    fetch:withCors(()=>new Response(null),key=>new Map(envVars).get(key))
  })}};
  vm.runInNewContext(code,{URL,Response,Deno,EdgeRuntime,console:{log(){},error(){}}});
  assert.equal((await handler(request('https://org.invalid:8443'))).status,200);
  assert.equal((await handler(request('https://stale.invalid'))).status,403);
});
test('current-password UI remains off until both operator checks pass',()=>{
  const flags=execFileSync('bash',['-c',`set -e
    source deploy/spark-cli/lib/core.sh
    SUPABASE_ROOT=$(mktemp -d)
    trap 'rm -rf "$SUPABASE_ROOT"' EXIT
    for setting in none GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD SPARK_CURRENT_PASSWORD_TESTED; do
      echo "$setting=true" >>"$SUPABASE_ROOT/.env"
      spark_auth_build_gate "$SUPABASE_ROOT/build"
      env_get "$SUPABASE_ROOT/build" VITE_AUTH_CURRENT_PASSWORD_ENFORCED
    done`]).toString().trim().split(/\s+/);
  assert.deepEqual(flags,['false','false','true']);
});
