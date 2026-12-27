import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBalePollBatch, runBalePoll, baleWebhookAbsent } from '../../supabase/functions/_shared/balePolling.ts';
const nonce='a'.repeat(64);
test('Bale poll normalizes only private new-message commands and never includes raw text',()=>{
 const rows=parseBalePollBatch([{update_id:2,message:{chat:{id:123,type:'private'},text:'/start '+nonce,from:{first_name:'private name',id:123}}},{update_id:1,message:{chat:{id:222,type:'group'},text:'/start '+nonce}},{update_id:3,message:{chat:{id:123,type:'private'},text:'/help'}}]);
 assert.deepEqual(rows,[{update_id:1,command:'ignore'},{update_id:2,command:'link',chat_id:'123',nonce},{update_id:3,command:'help',chat_id:'123'}]);
 assert.equal(parseBalePollBatch([{update_id:1},{update_id:1}]),null);
 assert.equal(parseBalePollBatch([{update_id:-1}]),null);
});
const response=(result:unknown)=>new Response(JSON.stringify({ok:true,result}));
test('No provider call when polling disabled or gateway active; does not delete registered webhook',async()=>{
 for(const mode of ['disabled','gateway','webhook']){
  const calls:string[]=[];
  const client={rpc:async(name:string)=>{calls.push(name);return {error:null,data:name.includes('claim')?(mode==='disabled'?{state:'disabled'}:{state:'claimed',lease_id:'test',token:'123:abc',offset:null,revision:1}):true}}};
  const fetcher=async(url:RequestInfo|URL)=>{calls.push(String(url));return response({url:'https://example.com/'});};
  const r=await runBalePoll(client,mode==='gateway',fetcher as typeof fetch);
  assert.equal(r.state,mode==='gateway'?'gateway_active':mode==='webhook'?'blocked_webhook':'disabled');
  assert.equal(calls.some(s=>s.includes('getUpdates')),false);
  assert.equal(calls.some(s=>s.includes('deleteWebhook')),false);
  if(mode==='disabled'||mode==='gateway')assert.equal(calls.some(s=>s.startsWith('https:')),false);
 }
});
test('Worker passes committed cursor; failed atomic apply never retries or sends reply',async()=>{
 const calls:string[]=[];
 const client={rpc:async(name:string,params?:Record<string,unknown>)=>{calls.push(name);
  if(name.includes('claim'))return {data:{state:'claimed',lease_id:'test',token:'123:abc',offset:8,revision:1},error:null};
  if(name.includes('apply')){assert.deepEqual(params?.p_items,[{update_id:8,command:'link',chat_id:'123',nonce}]);return {data:null,error:{code:'DB'}};}
  return {data:true,error:null};}};
 const fetcher=async(url:RequestInfo|URL,init?:RequestInit)=>{calls.push(String(url));if(String(url).endsWith('/getWebhookInfo'))return response({url:''});
  assert.equal(String(url).endsWith('/getUpdates'),true);assert.deepEqual(JSON.parse(String(init?.body)),{limit:10,timeout:0,offset:8});return response([{update_id:8,message:{chat:{id:123,type:'private'},text:'/start '+nonce}}]);};
 const r=await runBalePoll(client,false,fetcher as typeof fetch);
 assert.equal(r.state,'processing_error');assert.equal(calls.filter(s=>s.includes('getUpdates')).length,1);assert.equal(calls.some(s=>s.includes('sendMessage')),false);
});
test('Empty webhook verified explicitly; malformed/failed response is not absence',async()=>{
 assert.equal(await baleWebhookAbsent('123:abc',async()=>response({url:''})),true);
 assert.equal(await baleWebhookAbsent('123:abc',async()=>response({url:'https://example.com/'})),false);
 assert.equal(await baleWebhookAbsent('123:abc',async()=>response({})),null);
});