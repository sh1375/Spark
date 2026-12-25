export const MAX_WORKBOOK_BYTES=10*1024*1024;
export const MAX_BACKUP_JSON_BYTES=20*1024*1024;
const MAX_INFLATED=32*1024*1024;
const MAX_ENTRY=16*1024*1024;
const MAX_ENTRIES=2048;
export const MAX_WORKBOOK_ROWS=20_000;
export const MAX_WORKBOOK_CELLS=500_000;
export function checkInputFile(file:Pick<File,"size">,max:number):void{
  if(!Number.isSafeInteger(file.size)||file.size<1||file.size>max)throw new Error("حجم فایل نامعتبر است یا بیشتر از سقف مجاز است.");
}
const fail=()=>{throw new Error("ساختار یا حجم بازشده فایل Excel از محدودیت مجاز عبور کرده است.");};
/** Scan the complete ZIP central directory, then stream actual deflated bytes
 * within a fixed resource budget before invoking the workbook parser. No extraction. */
export async function validateWorkbookZip(buffer:ArrayBuffer):Promise<void>{
  if(buffer.byteLength<22||buffer.byteLength>MAX_WORKBOOK_BYTES)fail();
  const bytes=new Uint8Array(buffer),v=new DataView(buffer);
  let e=-1;
  for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)
    if(v.getUint32(i,true)===0x06054b50&&i+22+v.getUint16(i+20,true)===bytes.length){e=i;break;}
  if(e<0||v.getUint16(e+4,true)!==0||v.getUint16(e+6,true)!==0)fail();
  const count=v.getUint16(e+10,true),dirSize=v.getUint32(e+12,true),dirOffset=v.getUint32(e+16,true);
  if(!count||count>MAX_ENTRIES||v.getUint16(e+8,true)!==count||dirOffset+dirSize!==e)fail();
  let pos=dirOffset,total=0;
  const entries:{offset:number;end:number;method:number;compressed:number;expanded:number;data:number}[]=[];
  const names=new Set<string>();
  for(let i=0;i<count;i++){
    if(pos+46>e||v.getUint32(pos,true)!==0x02014b50)fail();
    const flags=v.getUint16(pos+8,true),method=v.getUint16(pos+10,true);
    const compressed=v.getUint32(pos+20,true),expanded=v.getUint32(pos+24,true);
    const nameLen=v.getUint16(pos+28,true),extra=v.getUint16(pos+30,true),comment=v.getUint16(pos+32,true);
    const offset=v.getUint32(pos+42,true),next=pos+46+nameLen+extra+comment;
    if(next>e||!nameLen||flags&1||![0,8].includes(method)||expanded>MAX_ENTRY||
       compressed>MAX_WORKBOOK_BYTES||v.getUint16(pos+34,true)!==0||offset+30>dirOffset)fail();
    total+=expanded;if(total>MAX_INFLATED)fail();
    let name:string;try{name=new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(pos+46,pos+46+nameLen));}catch{fail();return;}
    if(names.has(name)||name.startsWith("/")||name.includes("\\")||name.includes("\0")||name.split("/").includes(".."))fail();
    names.add(name);
    if(v.getUint32(offset,true)!==0x04034b50||v.getUint16(offset+6,true)!==flags||v.getUint16(offset+8,true)!==method)fail();
    const localName=v.getUint16(offset+26,true),localExtra=v.getUint16(offset+28,true);
    const data=offset+30+localName+localExtra,end=data+compressed;
    if(localName!==nameLen||end>dirOffset||data>dirOffset)fail();
    for(let j=0;j<nameLen;j++)if(bytes[offset+30+j]!==bytes[pos+46+j])fail();
    if(!(flags&8)&&(v.getUint32(offset+18,true)!==compressed||v.getUint32(offset+22,true)!==expanded))fail();
    if(method===0&&compressed!==expanded)fail();
    entries.push({offset,end,method,compressed,expanded,data});pos=next;
  }
  if(pos!==e||!names.has("[Content_Types].xml")||!names.has("xl/workbook.xml"))fail();
  entries.sort((a,b)=>a.offset-b.offset);
  for(let i=1;i<entries.length;i++)if(entries[i-1].end>entries[i].offset)fail();
  // Central directory sizes are attacker-controlled. Verify actual inflated
  // byte counts; never allocate expanded entries as complete arrays.
  let actual=0;
  for(const entry of entries){
    if(entry.method===0){actual+=entry.expanded;continue;}
    const source=new Blob([bytes.subarray(entry.data,entry.end)]).stream();
    const reader=source.pipeThrough(new DecompressionStream("deflate-raw")).getReader();
    let expanded=0;
    try{
      for(;;){
        const {done,value}=await reader.read();
        if(done)break;
        expanded+=value.byteLength;actual+=value.byteLength;
        if(expanded>entry.expanded||actual>MAX_INFLATED){void reader.cancel().catch(()=>undefined);fail();}
      }
    }catch{fail();}
    finally{reader.releaseLock();}
    if(expanded!==entry.expanded)fail();
  }
}
