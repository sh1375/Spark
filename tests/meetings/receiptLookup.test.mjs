import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transformSync} from 'esbuild';

const source=readFileSync('supabase/functions/send-sms/handler.ts','utf8')
  .replace(/^import .*$/gm,'').replace('export async function handleSendSms','async function handleSendSms');
const build=new Function('createClient','Deno','requireFullAuthAccess','deniedResponse','fetch',
  transformSync(source,{loader:'ts'}).code+';return handleSendSms');

async function scenario(code, allowed=true, provider='rahyab_rest'){
  const calls=[];
  let saved=null;
  const client={
    auth:{getUser:async()=>({data:{user:{id:'owner'}}})},
    rpc:async(name,args)=>{
      assert.equal(name,'meeting_sms_receipts_v1');
      assert.equal(args.p_meeting_id,'m');
      return {data:allowed?[{lookup:'l'}]:[]};
    },
    from(table){
      return {
        select(){return this;},eq(){return this;},
        update(value){saved=value;return this;},
        maybeSingle:async()=>({data:table==='profiles'?{is_active:true}:{provider_id:'p',provider_message_id:'123456789'}}),
        limit:async()=>({data:[{provider_type:provider,api_url:'https://example.invalid',username:'demo',password:'demo'}]})
      };
    }
  };
  const handler=build(()=>client,{env:{get:()=>''}},async()=>({ok:true,userId:'owner',userClient:client}),
    ()=>new Response(null,{status:403}),async(url,options)=>{
      calls.push([new URL(url).pathname,options.method]);
      return new Response(code,{status:200});
    });
  const result=await handler(new Request('https://example.invalid',{method:'POST',
    headers:{Authorization:'Bearer fixture'},body:JSON.stringify({mode:'meeting_delivery_lookup',meetingId:'m',logId:'l'})}));
  return {result,calls,saved};
}
for(const [code,status] of Object.entries({'0':'pending','2':'delivered','5':'not_delivered','9':'blocked'})){
  test('delivery '+status+' never sends another SMS',async()=>{
    const {result,calls,saved}=await scenario(code);
    assert.deepEqual(calls,[['/url/delivery.ashx','GET']]);
    assert.equal(saved.delivery_status,status);
    assert.deepEqual(await result.json(),{deliveryStatus:status,deliveryCheckedAt:saved.delivery_checked_at});
  });
}
test('deny unrelated log before provider lookup',async()=>{
  const {result,calls}=await scenario('2',false);
  assert.equal(result.status,403);
  assert.equal(calls.length,0);
});
test('unsupported provider cannot fall through to sending',async()=>{
  const {result,calls}=await scenario('2',true,'other');
  assert.equal(result.status,400);
  assert.equal(calls.length,0);
});
