// Candidate-only first-party password authorization code flow. The application
// never accepts a password in native-code mode; credentials are entered at the
// separate configured Auth origin. Session tokens never enter a URL.
const pendingKey='spark-native-password-pkce-v1';
export type LoginMethod='username'|'email'|'phone';
type NativeConfig={clientId:string;authOrigin:string;callback:string;appOrigin:string};
export type NativeRequest={client_id:string;redirect_uri:string;state:string;code_challenge:string;code_challenge_method:'S256';method:LoginMethod};
const methods=['username','email','phone'] as const;
export const nativePasswordCodeEnabled=import.meta.env.VITE_SPARK_NATIVE_PASSWORD_CODE_ENABLED==='true';
export function nativeCodeConfig():NativeConfig|null{
  if(!nativePasswordCodeEnabled)return null;
  try {
    const clientId=import.meta.env.VITE_SPARK_NATIVE_PASSWORD_CODE_CLIENT??'';
    const authOrigin=import.meta.env.VITE_SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN??'';
    const callback=import.meta.env.VITE_SPARK_NATIVE_PASSWORD_CODE_REDIRECT??'';
    const auth=new URL(authOrigin), redirect=new URL(callback);
    if(!/^[A-Za-z0-9._-]{1,128}$/.test(clientId)||auth.protocol!=='https:'||auth.origin!==authOrigin||redirect.protocol!=='https:'||redirect.href!==callback||redirect.username||redirect.password||redirect.pathname!=='/auth/callback'||redirect.search||redirect.hash||redirect.origin===auth.origin)return null;
    return {clientId,authOrigin,callback,appOrigin:redirect.origin};
  }catch{return null;}
}
function b64(bytes:Uint8Array):string{return btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');}
export function canonical32(value:unknown):value is string{
  if(typeof value!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(value))return false;
  try{const b=atob(value.replace(/-/g,'+').replace(/_/g,'/')+'=');return b.length===32&&b64(Uint8Array.from(b,c=>c.charCodeAt(0)))===value;}catch{return false;}
}
function random32():string{return b64(crypto.getRandomValues(new Uint8Array(32)));}
function parseFragment(hash:string,keys:string[]):Record<string,string>|null{
  if(!hash.startsWith('#'))return null;
  const p=new URLSearchParams(hash.slice(1));const out:Record<string,string>={};
  if([...p.keys()].length!==keys.length)return null;
  for(const key of keys){const values=p.getAll(key);if(values.length!==1||!values[0])return null;out[key]=values[0];}
  return out;
}
type Pending={state:string;verifier:string;issuedAt:number;clientId:string;callback:string};
export async function beginNativePasswordLogin(method:LoginMethod):Promise<void>{
  const c=nativeCodeConfig();
  if(!c||location.origin!==c.appOrigin||!methods.includes(method))throw new Error('native login unavailable');
  const state=random32(),verifier=random32();
  const challenge=b64(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
  const pending:Pending={state,verifier,issuedAt:Date.now(),clientId:c.clientId,callback:c.callback};
  // If storage is unavailable, fail closed; never send verifier to Auth origin.
  sessionStorage.setItem(pendingKey,JSON.stringify(pending));
  const destination=new URL('/login',c.authOrigin);
  destination.hash=new URLSearchParams({client_id:c.clientId,redirect_uri:c.callback,state,code_challenge:challenge,code_challenge_method:'S256',method}).toString();
  location.assign(destination.href);
}
let authRequest:NativeRequest|null|undefined;
export function getNativeAuthRequest():NativeRequest|null{
  // React StrictMode can render twice; parse and clear fragment exactly once.
  if(authRequest!==undefined)return authRequest;
  authRequest=null;
  const c=nativeCodeConfig();
  if(!c||location.origin!==c.authOrigin||location.pathname!=='/login'||location.search)return null;
  const p=parseFragment(location.hash,['client_id','redirect_uri','state','code_challenge','code_challenge_method','method']);
  history.replaceState(null,'',location.pathname);
  if(!p||p.client_id!==c.clientId||p.redirect_uri!==c.callback||p.code_challenge_method!=='S256'||!canonical32(p.state)||!canonical32(p.code_challenge)||!methods.includes(p.method as LoginMethod))return null;
  authRequest={client_id:p.client_id,redirect_uri:p.redirect_uri,state:p.state,code_challenge:p.code_challenge,code_challenge_method:'S256',method:p.method as LoginMethod};
  return authRequest;
}
type Result={status:number;data:Record<string,unknown>};
async function nativeEndpoint(endpoint:'password-login'|'request-phone-login-otp-v2'|'verify-phone-login-otp-v2',body:Record<string,unknown>):Promise<Result>{
  const r=await fetch('/functions/v1/'+endpoint,{
    method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
    signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','apikey':import.meta.env.VITE_SUPABASE_ANON_KEY},body:JSON.stringify(body)
  });
  const result=await r.json().catch(()=>({}));
  return {status:r.status,data:result&&typeof result==='object'&&!Array.isArray(result)?result:{}};
}
export async function authorizeNativePassword(request:NativeRequest,method:LoginMethod,identifier:string,password:string):Promise<number>{
  const c=nativeCodeConfig();
  if(!c||location.origin!==c.authOrigin||!methods.includes(method)||getNativeAuthRequest()!==request)throw new Error('native login unavailable');
  const result=await nativeEndpoint('password-login',{...request,operation:'authorize',method,identifier,password});
  if(result.status!==200)return result.status;
  const {code,state,redirect_uri,client_id}=result.data;
  if(!canonical32(code)||state!==request.state||redirect_uri!==c.callback||client_id!==c.clientId)throw new Error('native login response invalid');
  const callback=new URL(c.callback);callback.hash=new URLSearchParams({code,state:request.state}).toString();
  location.replace(callback.href);
  return 200;
}
export async function nativeSmsRequest(request:NativeRequest,phone:string):Promise<Result>{
  const c=nativeCodeConfig();
  if(!c||location.origin!==c.authOrigin||getNativeAuthRequest()!==request)throw new Error('native login unavailable');
  return nativeEndpoint('request-phone-login-otp-v2',{phone});
}
export async function nativeSmsVerify(request:NativeRequest,phone:string,challenge_id:string,otp:string):Promise<Result>{
  const c=nativeCodeConfig();
  if(!c||location.origin!==c.authOrigin||getNativeAuthRequest()!==request)throw new Error('native login unavailable');
  const {client_id,redirect_uri,state,code_challenge,code_challenge_method}=request;
  const result=await nativeEndpoint('verify-phone-login-otp-v2',{phone,challenge_id,otp,client_id,redirect_uri,state,code_challenge,code_challenge_method});
  if(result.status!==200)return result;
  const {code,state:returnedState,redirect_uri:returnedUri,client_id:returnedClient}=result.data;
  if(!canonical32(code)||returnedState!==state||returnedUri!==c.callback||returnedClient!==c.clientId)throw new Error('native SMS response invalid');
  const callback=new URL(c.callback);callback.hash=new URLSearchParams({code,state,flow:'sms'}).toString();
  location.replace(callback.href);
  return result;
}
let callbackPromise:Promise<void>|undefined;
export function completeNativeCallback():Promise<void>{
  if(callbackPromise)return callbackPromise;
  callbackPromise=(async()=>{
    const c=nativeCodeConfig();
    if(!c||location.origin!==c.appOrigin||location.href.split('#')[0]!==c.callback)throw new Error('invalid native callback');
    const sms=parseFragment(location.hash,['code','state','flow']);
    const p=sms?.flow==='sms'?sms:parseFragment(location.hash,['code','state']);
    // Clear the code before loading the SDK, performing fetch, or rendering errors.
    history.replaceState(null,'',location.pathname);
    const raw=sessionStorage.getItem(pendingKey);sessionStorage.removeItem(pendingKey);
    let pending:Pending;try{pending=JSON.parse(raw??'null');}catch{throw new Error('invalid native state');}
    if(!p||!pending||!canonical32(p.code)||!canonical32(p.state)||!canonical32(pending.verifier)||p.state!==pending.state||pending.clientId!==c.clientId||pending.callback!==c.callback||!Number.isFinite(pending.issuedAt)||pending.issuedAt>Date.now()||Date.now()-pending.issuedAt>600000)throw new Error('invalid native state');
    const result=await nativeEndpoint(sms?.flow==='sms'?'verify-phone-login-otp-v2':'password-login',{operation:'exchange',client_id:c.clientId,redirect_uri:c.callback,code:p.code,state:p.state,code_verifier:pending.verifier});
    if(result.status!==200||typeof result.data.access_token!=='string'||typeof result.data.refresh_token!=='string')throw new Error('native code exchange failed');
    const {supabase}=await import('../../../lib/supabase');
    const session=await supabase.auth.setSession({access_token:result.data.access_token,refresh_token:result.data.refresh_token});
    if(session.error||!session.data.user)throw new Error('native session invalid');
    const {recordBrowserLoginConnection}=await import('./browserLoginConnection');
    await recordBrowserLoginConnection();
    location.replace(c.appOrigin+'/');
  })();
  return callbackPromise;
}
