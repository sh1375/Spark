const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function validRestoredMinutePath(row:Record<string,unknown>):boolean{
  const {id,minute_id,stored_filename,storage_path}=row;
  return typeof id==="string"&&UUID.test(id)&&typeof minute_id==="string"&&UUID.test(minute_id)&&
    typeof stored_filename==="string"&&stored_filename.length>=1&&stored_filename.length<=120&&
    !stored_filename.startsWith(".")&&/^[\p{L}\p{N}_.-]+$/u.test(stored_filename)&&
    storage_path==="minutes/"+minute_id+"/"+id+"/"+stored_filename;
}
export async function boundedBackupJson(req:Request,max=20*1024*1024):Promise<{ok:true;data:unknown}|{ok:false;status:400|413|415}>{
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type")??""))return {ok:false,status:415};
  const length=req.headers.get("content-length");
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>max))return {ok:false,status:413};
  const reader=req.body?.getReader();
  if(!reader)return {ok:false,status:400};
  let used=0,expired=false;const chunks:Uint8Array<ArrayBuffer>[]=[];
  const timer=setTimeout(()=>{expired=true;void reader.cancel().catch(()=>undefined);},30_000);
  try{
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      used+=value.byteLength;
      if(used>max){void reader.cancel().catch(()=>undefined);return {ok:false,status:413};}
      chunks.push(new Uint8Array(value));
    }
    if(expired||!used)return {ok:false,status:400};
    const body=await new Blob(chunks).arrayBuffer();
    return {ok:true,data:JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(body))};
  }catch{return {ok:false,status:400};}
  finally{clearTimeout(timer);reader.releaseLock();}
}
