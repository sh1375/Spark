import { canonical32,nativeCodeConfig } from './nativePasswordCode';
export type AccountKind='register'|'reset';
const paths={register:'/register',reset:'/forgot-password'} as const;
async function endpoint(body:Record<string,unknown>){
  const r=await fetch('/functions/v1/native-account-flow',{method:'POST',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','apikey':import.meta.env.VITE_SUPABASE_ANON_KEY},body:JSON.stringify(body)});
  const data=await r.json().catch(()=>({}));
  if(!r.ok||data.ok!==true)throw new Error(r.status===429?'RATE_LIMITED':'ACCOUNT_FLOW_INVALID');
  return data;
}
export async function beginNativeAccountFlow(kind:AccountKind){
  const c=nativeCodeConfig();
  if(!c||!Object.hasOwn(paths,kind)||(location.origin!==c.appOrigin&&location.origin!==c.authOrigin))throw Error('ACCOUNT_FLOW_INVALID');
  const data=await endpoint({operation:'start',kind});
  if(!canonical32(data.grant))throw Error('ACCOUNT_FLOW_INVALID');
  const target=new URL(paths[kind],c.authOrigin);
  // Only a short-lived, single-use grant in a fragment. No OTP/password/session.
  target.hash=new URLSearchParams({grant:data.grant}).toString();
  location.assign(target.href);
}
let redeemed:Promise<string>|undefined;
export function redeemNativeAccountFlow(kind:AccountKind):Promise<string>{
  if(redeemed)return redeemed;
  redeemed=(async()=>{
    const c=nativeCodeConfig();
    if(!c||location.origin!==c.authOrigin||location.pathname!==paths[kind]||location.search)throw Error('ACCOUNT_FLOW_INVALID');
    const p=new URLSearchParams(location.hash.slice(1));
    history.replaceState(null,'',location.pathname);
    if([...p.keys()].length!==1||!canonical32(p.get('grant')))throw Error('ACCOUNT_FLOW_INVALID');
    const data=await endpoint({operation:'redeem',kind,grant:p.get('grant')});
    if(!canonical32(data.token))throw Error('ACCOUNT_FLOW_INVALID');
    // Kept only in this page's memory, never local/session storage or URL.
    return data.token as string;
  })();
  return redeemed;
}
