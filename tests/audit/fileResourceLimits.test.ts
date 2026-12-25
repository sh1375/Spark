import test from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { checkInputFile, validateWorkbookZip, MAX_WORKBOOK_BYTES } from "../../src/lib/fileResourceLimits.ts";
import { boundedBackupJson, validRestoredMinutePath } from "../../supabase/functions/_shared/backupAdmission.ts";
type Entry={name:string;data:Buffer;declared?:number};
function makeZip(entries:Entry[]):ArrayBuffer{
 const locals:Buffer[]=[],central:Buffer[]=[];let offset=0;
 for(const entry of entries){
  const name=Buffer.from(entry.name),compressed=deflateRawSync(entry.data),expanded=entry.declared??entry.data.length;
  const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50,0);h.writeUInt16LE(20,4);h.writeUInt16LE(8,8);h.writeUInt32LE(compressed.length,18);h.writeUInt32LE(expanded,22);h.writeUInt16LE(name.length,26);
  const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50,0);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(8,10);c.writeUInt32LE(compressed.length,20);c.writeUInt32LE(expanded,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
  locals.push(h,name,compressed);central.push(c,name);offset+=h.length+name.length+compressed.length;
 }
 const cd=Buffer.concat(central),end=Buffer.alloc(22);
 end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(entries.length,8);end.writeUInt16LE(entries.length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);
 return Uint8Array.from(Buffer.concat([...locals,cd,end])).buffer;
}
const base=[{name:"[Content_Types].xml",data:Buffer.from("<Types/>")},{name:"xl/workbook.xml",data:Buffer.from("<workbook/>")}];
test("workbook preflight validates actual deflate output before parser",async()=>{
 await validateWorkbookZip(makeZip(base));
 await assert.rejects(validateWorkbookZip(makeZip([...base,{name:"xl/worksheets/sheet1.xml",data:Buffer.alloc(65536,65),declared:1}])));
 await assert.rejects(validateWorkbookZip(makeZip([...base,{name:"../outside.xml",data:Buffer.from("x")}])));
 await assert.rejects(validateWorkbookZip(makeZip([...base,{name:"xl/huge.xml",data:Buffer.from("x"),declared:32*1024*1024}])));
 assert.throws(()=>checkInputFile({size:MAX_WORKBOOK_BYTES+1},MAX_WORKBOOK_BYTES));
});
test("backup JSON checks stream bytes and restored path identity",async()=>{
 const id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",minute_id="bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
 const row={id,minute_id,stored_filename:"گزارش.pdf",storage_path:`minutes/${minute_id}/${id}/گزارش.pdf`};
 assert.equal(validRestoredMinutePath(row),true);
 assert.equal(validRestoredMinutePath({...row,storage_path:"minutes/other/"+id+"/گزارش.pdf"}),false);
 assert.equal(validRestoredMinutePath({...row,stored_filename:"../file.pdf",storage_path:`minutes/${minute_id}/${id}/../file.pdf`}),false);
 const good=new Request("https://fixture.invalid",{method:"POST",headers:{"content-type":"application/json"},body:'{"tables":{}}'});
 assert.deepEqual(await boundedBackupJson(good,64),{ok:true,data:{tables:{}}});
 const bad=new Request("https://fixture.invalid",{method:"POST",headers:{"content-type":"application/json","content-length":"1"},body:JSON.stringify({x:"x".repeat(200)})});
 assert.deepEqual(await boundedBackupJson(bad,64),{ok:false,status:413});
});
