/**
 * Transport-level session guard. The native token's decoded claims are NOT trusted
 * until the independent authenticated PostgREST FULL-access RPC verifies them.
 * Binary Phoenix broadcasts can only pass after a verified JSON join.
 */
export const FRAME_MAX = 1_048_576;
export const MAX_QUEUED = 32;
export const MAX_QUEUED_BYTES = 4 * FRAME_MAX;
export type Frame = string | Uint8Array;
export type Identity = { userId: string; sessionId: string };
export type Verified = Identity & { token: string };
export type Verifier = (token: string) => Promise<Identity | null>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);
const text = new TextDecoder("utf-8",{fatal:true});
const encoder = new TextEncoder();
export function frameSize(x: Frame): number {
  return typeof x === "string" ? encoder.encode(x).byteLength : x.byteLength;
}
export function decodeUntrustedIdentity(token: string): Identity | null {
  try {
    if (token.length > 16384) return null;
    const parts=token.split(".");
    if(parts.length!==3||!parts.every(p=>/^[A-Za-z0-9_-]+$/.test(p))) return null;
    const raw=parts[1].replace(/-/g,"+").replace(/_/g,"/");
    const claims=JSON.parse(text.decode(Uint8Array.from(atob(raw.padEnd(Math.ceil(raw.length/4)*4,"=")),c=>c.charCodeAt(0))));
    if(!object(claims)||claims.role!=="authenticated"||typeof claims.sub!=="string"||!uuid.test(claims.sub)||typeof claims.session_id!=="string"||!uuid.test(claims.session_id))return null;
    return {userId:claims.sub,sessionId:claims.session_id};
  } catch{return null}
}
function same(a:Identity,b:Identity):boolean {
  return a.userId===b.userId&&a.sessionId===b.sessionId;
}
export function makeVerifier(url:URL,anonKey:string,fetcher:typeof fetch=fetch):Verifier {
  return async(token)=>{
    const claimed=decodeUntrustedIdentity(token);
    if(!claimed){console.warn("Realtime guard verification: malformed_identity");return null;}
    try{
      const response=await fetcher(url,{
        method:"POST",headers:{"Authorization":"Bearer "+token,"apikey":anonKey,"Content-Type":"application/json","Accept":"application/json"},
        body:"{}",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(2500),
      });
      if(!response.ok){console.warn(`Realtime guard verification: RPC HTTP ${response.status}`);await response.body?.cancel();return null;}
      // Response is from a fixed trusted private endpoint, but still cap output.
      const reader=response.body?.getReader();
      if(!reader)return null;
      let length=0;const chunks:Uint8Array[]=[];
      for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;
        if(length>65536){await reader.cancel();return null;}chunks.push(value);}
      const bytes=new Uint8Array(length);let off=0;for(const chunk of chunks){bytes.set(chunk,off);off+=chunk.length;}
      const state=JSON.parse(text.decode(bytes));
      if(!object(state)||state.access_level!=="FULL"||state.has_session!==true||state.user_id!==claimed.userId||state.session_id!==claimed.sessionId){console.warn("Realtime guard verification: RPC denied or identity mismatch");return null;}
      return claimed;
    } catch {console.warn("Realtime guard verification: RPC unavailable");return null}
  };
}

type Phoenix = { topic:string; event:string; payload:Record<string,unknown> };
function parseFrame(data:string):Phoenix|null {
  try {
    const value=JSON.parse(data);
    let topic:unknown,event:unknown,payload:unknown;
    if(Array.isArray(value)&&value.length===5){[, ,topic,event,payload]=value;}
    else if(object(value)){({topic,event,payload}=value);}
    else return null;
    if(typeof topic!=="string"||topic.length>2048||!topic||typeof event!=="string"||event.length>256||!event||!object(payload))return null;
    return {topic,event,payload};
  }catch{return null}
}
/** Supabase Realtime JS v2 uses binary kind=3 for client broadcasts only. */
function clientBinaryTopic(frame:Uint8Array):string|null {
  if(frame.length<7||frame[0]!==3||frame[6]>1)return null;
  const [joinLen,refLen,topicLen,eventLen,metaLen]=frame.subarray(1,6);
  if(!topicLen||!eventLen||7+joinLen+refLen+topicLen+eventLen+metaLen>frame.length)return null;
  try{return text.decode(frame.subarray(7+joinLen+refLen,7+joinLen+refLen+topicLen));}catch{return null}
}
export class SessionGate {
  private session:Verified|null=null;
  private topics=new Set<string>();
  constructor(private readonly verify:Verifier){}
  get bound():boolean{return this.session!==null}
  private async validate(token:string):Promise<boolean>{
    const id=await this.verify(token);
    if(!id||this.session&&!same(id,this.session))return false;
    this.session={...id,token};return true;
  }
  async inbound(frame:Frame):Promise<boolean>{
    if(frameSize(frame)>FRAME_MAX)return false;
    if(typeof frame!=="string"){
      const topic=clientBinaryTopic(frame);
      return !!topic&&this.topics.has(topic)&&!!this.session&&await this.validate(this.session.token);
    }
    const message=parseFrame(frame);if(!message)return false;
    if(message.event==="phx_join"||message.event==="access_token"){
      const token=message.payload.access_token;
      if(typeof token!=="string"||!message.topic.startsWith("realtime:"))return false;
      if(message.event==="access_token"&&!this.topics.has(message.topic))return false;
      if(!await this.validate(token))return false;
      if(message.event==="phx_join"){
        if(this.topics.size>=64&&!this.topics.has(message.topic))return false;
        this.topics.add(message.topic);
      }
      return true;
    }
    // Never let an unbound socket invoke application functionality.
    if(!this.session)return false;
    if(message.event==="heartbeat"&&message.topic==="phoenix")return await this.validate(this.session.token);
    if(!["broadcast","presence","phx_leave"].includes(message.event)||!this.topics.has(message.topic))return false;
    if(!await this.validate(this.session.token))return false;
    if(message.event==="phx_leave")this.topics.delete(message.topic);
    return true;
  }
  async outbound(frame:Frame):Promise<boolean>{
    if(!this.session||frameSize(frame)>FRAME_MAX)return false;
    // All upstream delivery is guarded, including binary fastlane, Presence,
    // Postgres Changes, system replies and control frames. Never relay before join.
    return await this.validate(this.session.token);
  }
}
