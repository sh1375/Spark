import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { canUploadPortalAsset, portalAssetPath } from "../../supabase/functions/_shared/portalAssetPolicy.ts";
const check=(...permissions:string[])=>async(p:string)=>permissions.includes(p);
test("branding roles are independent and both require portal access",async()=>{
 const appearance=check("config_view","config_platform.appearance");
 const minutes=check("config_view","config_modules.minutes_config");
 for(const key of ["logo_url","mobile_logo_url","favicon_url"]){
   assert.equal(await canUploadPortalAsset(key,appearance),true);
   assert.equal(await canUploadPortalAsset(key,minutes),false);
 }
 assert.equal(await canUploadPortalAsset("minutes_logo_url",minutes),true);
 assert.equal(await canUploadPortalAsset("minutes_logo_url",appearance),false);
 assert.equal(await canUploadPortalAsset("minutes_logo_url",check("config_modules.minutes_config")),false);
 assert.equal(await canUploadPortalAsset("logo_url",check("config_platform.appearance")),false);
 assert.equal(await canUploadPortalAsset("arbitrary",check("config_view","config_platform.appearance","config_modules.minutes_config")),false);
 const id="aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
 assert.equal(portalAssetPath("minutes_logo_url",id,"webp"),"minutes/logo/"+id+".webp");
 assert.equal(portalAssetPath("logo_url",id,"webp"),"logo_url-"+id+".webp");
 assert.throws(()=>portalAssetPath("minutes_logo_url","../bad","webp"));
});
test("both config clients invoke shared endpoint; no literal or aliased direct portal upload",()=>{
 const appearance=readFileSync("src/components/PortalConfigPage.tsx","utf8");
 const minutes=readFileSync("src/components/Minutes/MinutesConfigPanel.tsx","utf8");
 assert.match(appearance,/functions\.invoke\('portal-asset-upload'/);
 assert.match(minutes,/functions\.invoke\('portal-asset-upload'/);
 assert.match(minutes,/form\.append\('key','minutes_logo_url'\)/);
 assert.match(minutes,/\.remove\(\[oldPath\]\)/);
 assert.match(minutes,/new URL\(url, window\.location\.origin\)/);
 function walk(dir:string):string[]{
  return readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(join(dir,e.name)):/\.(ts|tsx)$/.test(e.name)?[join(dir,e.name)]:[]);
 }
 for(const path of walk("src")){
  const source=readFileSync(path,"utf8");
  assert.doesNotMatch(source,/\.from\(\s*['"]portal-assets['"]\s*\)\s*\.upload\(/,path);
  for(const match of source.matchAll(/\bconst\s+(\w+)\s*=\s*['"]portal-assets['"]/g))
   assert.doesNotMatch(source,new RegExp('\\.from\\(\\s*'+match[1]+'\\s*\\)\\s*\\.upload\\('),path);
 }
 const edge=readFileSync("supabase/functions/portal-asset-upload/index.ts","utf8");
 assert.ok(edge.indexOf("canUploadPortalAsset(key")<edge.indexOf("ImageMagick.read"));
 assert.match(edge,/portalAssetPath\(key as PortalAssetKey,crypto\.randomUUID\(\),outExt\)/);
});
