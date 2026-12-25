import { scanDocument } from "./localDocumentScan.ts";
import { canonical, contentMatches, extension, metadata, MAX_ATTACHMENT } from "./chatPolicy.ts";

type Failure = {ok:false; code:string; status:number};
type Success = {ok:true; mime:string; ext:string};
export function businessMetadata(name:string, declared:string, size:number, maxBytes=MAX_ATTACHMENT): Failure|Success {
  if (name.length<1 || new TextEncoder().encode(name).length>255) return {ok:false,code:"TYPE",status:415};
  if (!Number.isSafeInteger(size) || size<=0 || size>maxBytes) return {ok:false,code:"SIZE",status:413};
  const mime=canonical(name,declared);
  const issue=metadata(name,mime,size);
  if (issue) return {ok:false,code:issue,status:issue==="SIZE"?413:415};
  return {ok:true,mime,ext:extension(name)};
}
export type ScanProvider = typeof scanDocument;
/** No caller-supplied receipt or proof. Scanner checks the exact byte digest. */
export async function inspectBusinessAttachment(bytes:Uint8Array, ext:string, mime:string, deadline:number, inspect:ScanProvider=scanDocument):Promise<{ok:true}|Failure> {
  if(!contentMatches(bytes,mime)) return {ok:false,code:"FORMAT",status:415};
  let verdict:Awaited<ReturnType<ScanProvider>>;
  try { verdict=await inspect(bytes,ext,false,deadline); }
  catch { return {ok:false,code:"SCANNER",status:503}; }
  if(verdict==="busy") return {ok:false,code:"BUSY",status:429};
  if(verdict==="reject") return {ok:false,code:"CONTENT",status:415};
  if(verdict && typeof verdict==="object" && verdict.status==="rejected")
    return {ok:false,code:verdict.code,status:verdict.code==="FORMAT"?415:422};
  if(!verdict || typeof verdict!=="object" || verdict.status!=="clean")
    return {ok:false,code:"SCANNER",status:503};
  return {ok:true};
}
export async function readBusinessBytes(req:Request,size:number):Promise<Uint8Array|null> {
  const claimed=req.headers.get("content-length");
  if(claimed!==null&&(!/^\d+$/.test(claimed)||Number(claimed)!==size)) return null;
  const reader=req.body?.getReader();
  if(!reader) return null;
  const bytes=new Uint8Array(size);
  let used=0, expired=false;
  const timeout=setTimeout(()=>{expired=true;void reader.cancel().catch(()=>undefined);},30_000);
  try {
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      if(used+value.byteLength>size){void reader.cancel().catch(()=>undefined);return null;}
      bytes.set(value,used);used+=value.byteLength;
    }
    return !expired&&used===size?bytes:null;
  }catch{return null;}
  finally{clearTimeout(timeout);reader.releaseLock();}
}
