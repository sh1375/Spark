import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { transform } from 'esbuild';
import { webcrypto, createHash } from 'node:crypto';
import { telegramBotApiUrl } from '../../supabase/functions/_shared/telegramUrls.ts';
const secret='fixture-secret-32-character-long';
const derived=createHash('sha256').update('spark:bale:gateway:v2:'+secret).digest('hex');
async function invoke(channel, {active=true, configured=secret, credential, envToken='', chatType='private', edited=false,query=false,slash=false,botToken}={}) {
  const src=readFileSync('supabase/functions/'+channel+'-webhook/index.ts','utf8').replace(/^import.*$/gm,'');
  const {code}=await transform(src,{loader:'ts'});
  let handler, writes=0, sends=0;
  const q={select(){return q;},eq(){return q;},async maybeSingle(){return {data:{is_active:active,bot_token:botToken??(channel==='telegram'?'123456789:synthetic_token_not_a_real_secret':'fixture-bot'),webhook_secret:configured},error:null};}};
  vm.runInNewContext(code,{Request,Response,URL,TextEncoder,crypto:webcrypto,console,telegramBotApiUrl,
    Deno:{serve(fn){handler=fn;},env:{get(k){return {BALE_VERIFIED_GATEWAY:'true',SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture-key',BALE_BOT_TOKEN:envToken}[k];}}},
    createClient(){return {from(t){return t==='audit_logs'?{async insert(){writes++;}}:q;},async rpc(){writes++;return {data:{ok:true},error:null};}};},
    async fetch(){sends++;return new Response('{}');}});
  const url=new URL('https://example.invalid/functions/v1/'+channel+'-webhook');
  if(slash) url.pathname+="/";
  if(query) url.searchParams.set('proof',derived);
  const headers={};
  if (credential!==undefined) {
    if(channel==='telegram')headers['x-telegram-bot-api-secret-token']=credential;
    else headers['x-spark-bale-proof']=credential;
  }
  const res=await handler(new Request(url,{method:'POST',headers,body:JSON.stringify({[edited?'edited_message':'message']:{chat:{id:123,type:chatType},text:'/start '+'a'.repeat(32)}})}));
  return {status:res.status,writes,sends};
}
for(const channel of ['telegram','bale']) {
  test(channel+' rejects missing and invalid webhook proof before writes',async()=>{
    for(const credential of [undefined,'wrong']) {
      const result=await invoke(channel,{credential});
      assert.equal(result.status,401);assert.equal(result.writes,0);assert.equal(result.sends,0);
    }
  });
  test(channel+' rejects missing configuration and inactive bot even with token',async()=>{
    for(const options of [{configured:'',credential:secret},{active:false,credential:secret,envToken:'fixture-bot'}]){
      const result=await invoke(channel,options);
      assert.ok([401,403,503].includes(result.status));assert.equal(result.writes,0);assert.equal(result.sends,0);
    }
  });
  test(channel+' authentic proof preserves link flow',async()=>{
    const result=await invoke(channel,{credential:channel==='telegram'?secret:derived});
    assert.equal(result.status,200);assert.ok(result.writes>0);assert.equal(result.sends,1);
  });
}

test('Bale never links an account to a group or an edited message',async()=>{
  for(const options of [{chatType:'group'},{chatType:'channel'},{edited:true}]){
    const result=await invoke('bale',{credential:derived,...options});
    assert.equal(result.writes,0);assert.equal(result.sends,0);
  }
});
test('Bale rejects query credentials even with a valid header',async()=>{
  for (const credential of [undefined,derived]) {
    const result=await invoke('bale',{query:true,credential});
    assert.deepEqual(result,{status:401,writes:0,sends:0});
  }
});
test('Bale authenticates trailing slash callbacks identically',async()=>{
  for(const slash of [true,false]){
    assert.equal((await invoke('bale',{slash,credential:derived})).writes>0,true);
    assert.deepEqual(await invoke('bale',{slash,credential:'wrong'}),{status:401,writes:0,sends:0});
  }
});


test('Telegram refuses to fetch malformed stored bot token even for authenticated webhook',async()=>{
  const result=await invoke('telegram',{credential:secret,botToken:'123456789:synthetic_token_not_a_real_secret/../getMe'});
  assert.equal(result.status,200);assert.equal(result.sends,0);
});
