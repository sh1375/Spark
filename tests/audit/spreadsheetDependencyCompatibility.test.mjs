import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { utils, read, writeFile } from '../../src/lib/xlsxCompat.ts';

test('ExcelJS unzipper dependency is pinned to official fixed release',()=>{
 const manifest=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8'));
 const lock=JSON.parse(readFileSync(new URL('../../package-lock.json',import.meta.url),'utf8'));
 assert.equal(manifest.overrides.exceljs.unzipper,'0.12.5');
 const resolved=Object.entries(lock.packages).filter(([name])=>name.endsWith('/unzipper'));
 assert.ok(resolved.length>0);
 for(const [,entry] of resolved) assert.equal(entry.version,'0.12.5');
});
test('real workbook export/import roundtrip for JSON and AOA worksheets',async()=>{
 const wb=utils.book_new();
 utils.book_append_sheet(wb,utils.json_to_sheet([{name:'نام تست',count:3,active:true},{name:'Second',count:-7,active:false}]),'Users');
 utils.book_append_sheet(wb,utils.aoa_to_sheet([['عنوان','مقدار'],['داده',42]]),'Report');
 let blob, clicked=false, link;
 const create=URL.createObjectURL, revoke=URL.revokeObjectURL;
 const oldDocument=Object.getOwnPropertyDescriptor(globalThis,'document');
 try {
  URL.createObjectURL=value=>{blob=value;return 'blob:test';};
  URL.revokeObjectURL=()=>{};
  Object.defineProperty(globalThis,'document',{configurable:true,value:{createElement:()=>link={click(){clicked=true;}}}});
  await writeFile(wb,'compat.xlsx');
  assert.equal(link.download,'compat.xlsx'); assert.ok(clicked);
  assert.ok(blob instanceof Blob);
  const bytes=await blob.arrayBuffer();
  const result=await read(bytes);
  assert.deepEqual(result.SheetNames,['Users','Report']);
  assert.deepEqual(utils.sheet_to_json(result.Sheets.Users),[{name:'نام تست',count:3,active:true},{name:'Second',count:-7,active:false}]);
  assert.deepEqual(utils.sheet_to_json(result.Sheets.Report),[{'عنوان':'داده','مقدار':42}]);
 }finally{
  URL.createObjectURL=create;URL.revokeObjectURL=revoke;
  if(oldDocument)Object.defineProperty(globalThis,'document',oldDocument);else delete globalThis.document;
 }
});
