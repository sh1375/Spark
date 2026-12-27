import { authDbConnection } from "../_shared/scopedAuthDb.ts";
import { canonical32, nativeSmsConfig } from "../_shared/nativeSmsConfig.ts";
type Config=NonNullable<ReturnType<typeof nativeSmsConfig>>;
export type Session={accessToken:string;refreshToken:string;userId:string};
const {db,scoped}=authDbConnection(Deno.env.get("SPARK_SMS_HANDOFF_DB_URL")||"","spark_sms_handoff");
const encoder=new TextEncoder();
const random=(size:number)=>crypto.getRandomValues(new Uint8Array(size));
const b64=(b:Uint8Array)=>btoa(String.fromCharCode(...b));
const from64=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const b64url=(b:Uint8Array)=>b64(b).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
const digest=async(s:string)=>b64url(new Uint8Array(await crypto.subtle.digest("SHA-256",encoder.encode(s))));
async function encryptionKey(config:Config){
  const root=await crypto.subtle.importKey("raw",encoder.encode(config.key),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const derived=await crypto.subtle.sign("HMAC",root,encoder.encode("spark-native-sms-code-v1"));
  return crypto.subtle.importKey("raw",derived,"AES-GCM",false,["encrypt","decrypt"]);
}
const aad=(codeHash:string,stateHash:string,challenge:string)=>encoder.encode(JSON.stringify([codeHash,stateHash,challenge]));
export function validNativeSmsAuthorize(b:Record<string,unknown>,config:Config){
  const keys=["phone","otp","challenge_id","client_id","redirect_uri","state","code_challenge","code_challenge_method"];
  return Object.keys(b).length===keys.length&&keys.every(k=>Object.hasOwn(b,k))&&b.client_id===config.clientId&&b.redirect_uri===config.callback&&canonical32(b.state)&&canonical32(b.code_challenge)&&b.code_challenge_method==="S256";
}
export async function issueNativeSmsCode(config:Config,state:string,challenge:string,session:Session){
  if(!db)throw Error("DB_UNAVAILABLE");
  const code=b64url(random(32)),codeHash=await digest(code),stateHash=await digest(state),iv=random(12);
  const cipher=await crypto.subtle.encrypt({name:"AES-GCM",iv,additionalData:aad(codeHash,stateHash,challenge)},await encryptionKey(config),encoder.encode(JSON.stringify(session)));
  if(scoped)await db`select spark_worker_api.sms_issue(${codeHash},${stateHash},${challenge},${b64(iv)},${b64(new Uint8Array(cipher))})`;
  else await db.begin(async tx=>{
    await tx`delete from private.spark_native_sms_codes where expires_at<=clock_timestamp()`;
    await tx`insert into private.spark_native_sms_codes(code_hash,state_hash,code_challenge,iv,ciphertext,expires_at) values(${codeHash},${stateHash},${challenge},${b64(iv)},${b64(new Uint8Array(cipher))},clock_timestamp()+interval '90 seconds')`;
  });
  return {code,state,client_id:config.clientId,redirect_uri:config.callback};
}
export function validNativeSmsExchange(b:Record<string,unknown>,config:Config){
  const keys=["operation","client_id","redirect_uri","code","state","code_verifier"];
  return Object.keys(b).length===keys.length&&keys.every(k=>Object.hasOwn(b,k))&&b.operation==="exchange"&&b.client_id===config.clientId&&b.redirect_uri===config.callback&&canonical32(b.code)&&canonical32(b.state)&&canonical32(b.code_verifier);
}
export async function exchangeNativeSmsCode(config:Config,code:string,state:string,verifier:string):Promise<Session|null>{
  if(!db)throw Error("DB_UNAVAILABLE");
  const codeHash=await digest(code),stateHash=await digest(state),challenge=await digest(verifier);
  // One DELETE RETURNING is the atomic, single-use redemption gate. A wrong
  // verifier cannot consume another browser's code. No bearer token in URLs.
  const rows=scoped?await db`select iv,ciphertext from spark_worker_api.sms_consume(${codeHash},${stateHash},${challenge})`:await db`delete from private.spark_native_sms_codes where code_hash=${codeHash} and state_hash=${stateHash} and code_challenge=${challenge} and expires_at>clock_timestamp() returning iv,ciphertext`;
  if(rows.length!==1)return null;
  const row=rows[0];
  const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:from64(row.iv),additionalData:aad(codeHash,stateHash,challenge)},await encryptionKey(config),from64(row.ciphertext));
  const result=JSON.parse(new TextDecoder().decode(plain));
  if(typeof result?.accessToken!=="string"||typeof result?.refreshToken!=="string"||typeof result?.userId!=="string")throw Error("INVALID_SESSION");
  return result;
}
