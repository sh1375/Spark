// Native SMS uses the existing first-party Auth origin and exact app callback.
export const nativeSmsEnabled=Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_ENABLED")==="true";
export function canonical32(value:unknown):value is string {
  if(typeof value!=="string"||! /^[A-Za-z0-9_-]{43}$/.test(value))return false;
  try {const bytes=atob(value.replace(/-/g,"+").replace(/_/g,"/")+"=");return bytes.length===32&&btoa(bytes).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"")===value;}catch{return false;}
}
export function nativeSmsConfig(){
  try{
    const clientId=Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_CLIENT")??"";
    const authOrigin=Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN")??"";
    const callback=Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_REDIRECT")??"";
    const key=Deno.env.get("SPARK_NATIVE_PASSWORD_CODE_KEY")??"";
    const a=new URL(authOrigin),c=new URL(callback);
    if(!/^[A-Za-z0-9._-]{1,128}$/.test(clientId)||!canonical32(key)||a.protocol!=="https:"||a.origin!==authOrigin||c.protocol!=="https:"||c.href!==callback||c.username||c.password||c.pathname!=="/auth/callback"||c.search||c.hash||a.origin===c.origin)return null;
    return {clientId,authOrigin,callback,appOrigin:c.origin,key};
  }catch{return null;}
}

export function nativeCredentialOriginAllowed(origin:string|null):boolean {
  return !nativeSmsEnabled || (nativeSmsConfig()?.authOrigin===origin);
}
