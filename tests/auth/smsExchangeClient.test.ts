import test from 'node:test';
import assert from 'node:assert/strict';
import {exchangeSmsMfaProof, type SmsExchangeDependencies} from '../../src/features/auth/services/smsExchangeClient.ts';

const proof='a'.repeat(64);
function fixture(status=200,issued:unknown={access_token:'new-native-jwt',refresh_token:'new-native-refresh'},save=true) {
 const calls:any[]=[]; const saved:any[]=[];
 const deps:SmsExchangeDependencies={
  publicApiKey:'fixture-public-anon',
  getAccessToken:async()=> 'old-native-jwt',
  request:async (url,options)=>{
    calls.push({url,options});
    return new Response(JSON.stringify(issued),{status,headers:{'Content-Type':'application/json'}});
  },
  saveSession:async(credentials)=>{saved.push(credentials);return save},
 };
 return {deps,calls,saved};
}
test('successful one-time proof uses authenticated native endpoint then saves new credentials',async()=>{
 const {deps,calls,saved}=fixture();
 await exchangeSmsMfaProof(proof,deps);
 assert.equal(calls.length,1);assert.equal(calls[0].url,'/auth/v1/spark/sms-mfa-exchange');
 assert.equal(calls[0].options.headers.Authorization,'Bearer old-native-jwt');
 assert.equal(calls[0].options.cache,'no-store');
 assert.equal(calls[0].options.redirect,'error');
 assert.deepEqual(JSON.parse(calls[0].options.body),{proof});
 assert.deepEqual(saved,[{access_token:'new-native-jwt',refresh_token:'new-native-refresh'}]);
});
test('failed proof, invalid response or unchanged access never saves credentials',async()=>{
 for(const args of [[403,{}],[200,{access_token:'old-native-jwt',refresh_token:'new'}],[200,{access_token:'new',refresh_token:''}]] as const) {
  const {deps,saved}=fixture(args[0],args[1]);
  await assert.rejects(()=>exchangeSmsMfaProof(proof,deps),/MFA_EXCHANGE_FAILED/);
  assert.equal(saved.length,0);
 }
 const {deps,calls}=fixture();
 await assert.rejects(()=>exchangeSmsMfaProof('invalid',deps),/MFA_EXCHANGE_FAILED/);
 assert.equal(calls.length,0);
});
test('native success followed by local save failure is not reported as successful MFA',async()=>{
 const {deps}=fixture(200,undefined,false);
 await assert.rejects(()=>exchangeSmsMfaProof(proof,deps),/MFA_EXCHANGE_FAILED/);
});
