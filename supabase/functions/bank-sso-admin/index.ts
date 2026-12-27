import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { withCors } from "../_shared/cors.ts";
import { requireFullAuthAccess } from "../_shared/requireFullAuthAccess.ts";
import { boundedBusinessJson } from "../_shared/boundedBusinessJson.ts";

const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
const denied=()=>reply({error:"ACCESS"},403);
const unavailable=()=>reply({error:"SSO_UNAVAILABLE"},503);
const uuid=(v:unknown):v is string=>typeof v==="string"&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
function aal2(header:string):boolean{
  try {
    const encoded=header.replace(/^Bearer\s+/i,"").split(".")[1].replace(/-/g,"+").replace(/_/g,"/");
    return JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length/4)*4,"="))).aal==="aal2";
  }catch{return false;}
}
Deno.serve(withCors(async req=>{
  if(req.method==="OPTIONS")return new Response(null,{status:200});
  if(req.method!=="POST")return reply({error:"METHOD"},405);
  const auth=await requireFullAuthAccess(req,true);
  if(!auth.ok||!auth.userClient||!auth.userId)return denied();
  const admin=await auth.userClient.rpc("is_current_security_admin");
  if(admin.error||admin.data!==true)return denied();
  const parsed=await boundedBusinessJson(req,8192);
  if(!parsed.ok)return reply({error:"INVALID"},400);
  const p=parsed.value, action=p.action;
  if(typeof action!=="string"||!["status","test","save","enable","disable","link","unlink"].includes(action))return reply({error:"INVALID"},400);
  const allowed:Record<string,string[]>={status:["action"],test:["action","issuer","client_id"],save:["action","issuer","client_id","secret","identity_mode","claim_name","identity_scope","claim_authoritative"],enable:["action","issuer","client_id","secret","identity_mode","claim_name","identity_scope","claim_authoritative"],disable:["action"],link:["action","subject","user_id","identity_mode"],unlink:["action","user_id","identity_mode"]};
  if(Object.keys(p).some(k=>!allowed[action].includes(k)))return reply({error:"INVALID"},400);
  if(action!=="status"){
    // The full-access RPC verifies the token; independently verify the principal
    // before inspecting the signed assurance claim for this security mutation.
    const verified=await auth.userClient.auth.getUser();
    if(verified.error||verified.data.user?.id!==auth.userId||!aal2(req.headers.get("Authorization")||""))return reply({error:"MFA_REQUIRED"},403);
  }
  if(["save","enable","test"].includes(action)&&(typeof p.issuer!=="string"||p.issuer.length>2048||!p.issuer||typeof p.client_id!=="string"||p.client_id.length>255||!p.client_id))return reply({error:"INVALID"},400);
  if(["save","enable"].includes(action)&&(typeof p.secret!=="string"||p.secret.length>4096||/[\r\n\0]/.test(p.secret)))return reply({error:"INVALID"},400);
  if(["save","enable","link","unlink"].includes(action)&&!["subject","personnel"].includes(String(p.identity_mode)))return reply({error:"INVALID"},400);
  if(["save","enable"].includes(action)&&(typeof p.claim_name!=="string"||p.claim_name.length>128||typeof p.identity_scope!=="string"||p.identity_scope.length>128||typeof p.claim_authoritative!=="boolean"))return reply({error:"INVALID"},400);
  if((action==="link"||action==="unlink")&&!uuid(p.user_id))return reply({error:"INVALID"},400);
  if(action==="link"&&(typeof p.subject!=="string"||!p.subject||p.subject.length>255||/[\r\n\0]/.test(p.subject)))return reply({error:"INVALID"},400);
  const key=Deno.env.get("SPARK_BANK_SSO_ADMIN_KEY")||"";
  const encoded=Deno.env.get("SPARK_NATIVE_AUTH_CA_B64")||"";
  if(!key||!encoded||encoded.length>16384||Deno.env.get("SPARK_NATIVE_AUTH_TLS_REQUIRED")!=="true")return unavailable();
  let client:Deno.HttpClient|undefined;
  try {
    const ca=atob(encoded);
    if(!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n?$/.test(ca))return unavailable();
    client=Deno.createHttpClient({caCerts:[ca]});
    const result=await fetch("https://auth:9999/spark/bank-sso/admin",{
      client,method:"POST",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(20000),
      headers:{"Content-Type":"application/json","X-Spark-Bank-SSO-Admin-Key":key},
      body:JSON.stringify({...p,actor:auth.userId})
    });
    if(!result.ok){await result.body?.cancel();return reply({error:"SSO_REJECTED"},result.status===403?403:503);}
    const v=await result.json();
    // Never echo arbitrary native response properties or any credential.
    if(action==="status")return reply({ready:v.ready===true,enabled:v.enabled===true,configured:v.configured===true,
      issuer:typeof v.issuer==="string"?v.issuer:null,client_id:typeof v.client_id==="string"?v.client_id:null,callback:typeof v.callback==="string"?v.callback:null,identity_mode:v.identity_mode==="personnel"?"personnel":"subject",claim_name:typeof v.claim_name==="string"&&v.claim_name?v.claim_name:"sub",identity_scope:typeof v.identity_scope==="string"?v.identity_scope:""});
    return v.ok===true?reply({ok:true}):unavailable();
  }catch{return unavailable();}finally{client?.close();}
}));
