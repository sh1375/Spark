import { nativeCodeConfig, canonical32 } from './nativePasswordCode';
const KEY='spark-bank-sso-pkce-v1';
const path='/auth/v1/spark/bank-sso';
const b64=(b:Uint8Array)=>btoa(String.fromCharCode(...b)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/g,'');
const sameApp=()=>{const c=nativeCodeConfig();return c&&location.origin===c.appOrigin?c:null;};
function headers(){return {'Content-Type':'application/json','apikey':import.meta.env.VITE_SUPABASE_ANON_KEY};}
export async function bankSsoEnabled():Promise<boolean>{
  if(!sameApp())return false;
  try{const r=await fetch(path+'/status',{credentials:'same-origin',cache:'no-store',redirect:'error',headers:headers(),signal:AbortSignal.timeout(5000)});return r.ok&&(await r.json()).enabled===true;}catch{return false;}
}
export async function beginBankSso():Promise<void>{
  if(!sameApp())throw new Error('SSO unavailable');
  const verifier=b64(crypto.getRandomValues(new Uint8Array(32)));
  const challenge=b64(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
  sessionStorage.setItem(KEY,JSON.stringify({verifier,issued:Date.now()}));
  try{
    const r=await fetch(path+'/start',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',headers:headers(),body:JSON.stringify({challenge}),signal:AbortSignal.timeout(20000)});
    if(!r.ok)throw new Error('SSO unavailable');
    const data=await r.json(),u=new URL(data.url);
    if(u.protocol!=='https:'||u.username||u.password||u.hash)throw new Error('Invalid SSO redirect');
    location.assign(u.href);
  }catch(e){sessionStorage.removeItem(KEY);throw e;}
}
let completion:Promise<void>|undefined;
export function completeBankSso():Promise<void>{
  completion??=(async()=>{
    if(!sameApp()||location.pathname!=='/auth/sso-callback'||location.search)throw new Error('Invalid SSO callback');
    const hash=new URLSearchParams(location.hash.slice(1));
    history.replaceState(null,'',location.pathname);
    const raw=sessionStorage.getItem(KEY);sessionStorage.removeItem(KEY);
    const pending=JSON.parse(raw||'null');
    const code=hash.get('code');
    if([...hash.keys()].length!==1||!canonical32(code)||!pending||!canonical32(pending.verifier)||!Number.isFinite(pending.issued)||pending.issued>Date.now()||Date.now()-pending.issued>600000)throw new Error('Invalid SSO proof');
    const r=await fetch(path+'/exchange',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',headers:headers(),body:JSON.stringify({code,verifier:pending.verifier}),signal:AbortSignal.timeout(15000)});
    if(!r.ok)throw new Error('SSO exchange unavailable');
    const tokens=await r.json();
    if(typeof tokens.access_token!=='string'||typeof tokens.refresh_token!=='string')throw new Error('Invalid session');
    const {supabase}=await import('../../../lib/supabase');
    const session=await supabase.auth.setSession({access_token:tokens.access_token,refresh_token:tokens.refresh_token});
    if(session.error||!session.data.user)throw new Error('SSO session unavailable');
    const {recordBrowserLoginConnection}=await import('./browserLoginConnection');
    await recordBrowserLoginConnection();
    location.replace('/');
  })();
  return completion;
}
