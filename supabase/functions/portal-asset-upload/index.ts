import "jsr:@supabase/functions-js@2.111.0/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2.111.0";
import { ImageMagick, initializeImageMagick, MagickFormat } from "npm:@imagemagick/magick-wasm@0.0.42";
import { withCors } from "../_shared/cors.ts";
import { requireFullAuthAccess, hasCurrentPermission, deniedResponse } from "../_shared/requireFullAuthAccess.ts";
import { canUploadPortalAsset, portalAssetPermission, portalAssetPath, type PortalAssetKey } from "../_shared/portalAssetPolicy.ts";
import { boundedMultipart } from "../_shared/boundedMultipart.ts";
import { avatarDimensions } from "../_shared/avatarDimensions.ts";
import { canonical, contentMatches, extension, metadata } from "../_shared/chatPolicy.ts";

const wasmBytes=await Deno.readFile(new URL("magick.wasm",import.meta.resolve("npm:@imagemagick/magick-wasm@0.0.42")));
await initializeImageMagick(wasmBytes);
const MAX=2*1024*1024;
const PIXELS=4_000_000;
const DIMENSION=2048;
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{"Cache-Control":"no-store"}});
Deno.serve(withCors(async req=>{
  if(req.method==="OPTIONS")return new Response(null,{status:200});
  if(req.method!=="POST")return json({error:"INVALID"},405);
  const auth=await requireFullAuthAccess(req);
  if(!auth.ok || !await hasCurrentPermission(auth,"config_view"))return deniedResponse();
  const multipart=await boundedMultipart(req,MAX+64*1024);
  if(!multipart.ok)return json({error:multipart.status===413?"SIZE":"FORMAT"},multipart.status);
  const form=multipart.form,key=form.get("key"),file=form.get("file");
  if(form.getAll("key").length!==1||form.getAll("file").length!==1||typeof key!=="string"||!portalAssetPermission(key)||!(file instanceof File))return json({error:"INVALID"},400);
  if(!await canUploadPortalAsset(key,permission=>hasCurrentPermission(auth,permission)))return deniedResponse();
  if(file.size<1||file.size>MAX)return json({error:"SIZE"},413);
  const ext=extension(file.name),mime=canonical(file.name,file.type);
  if(!["jpg","jpeg","png","webp"].includes(ext)||metadata(file.name,mime,file.size)||!mime)return json({error:"FORMAT"},415);
  if(key==="favicon_url" && ext!=="png")return json({error:"FORMAT"},415);
  const bytes=new Uint8Array(await file.arrayBuffer());
  if(!contentMatches(bytes,mime))return json({error:"FORMAT"},415);
  const dimensions=avatarDimensions(bytes,ext==="jpeg"?"jpg":ext as "jpg"|"png"|"webp");
  const valid=(w:number,h:number)=>w>0&&h>0&&w<=DIMENSION&&h<=DIMENSION&&w*h<=PIXELS;
  if(!dimensions||!valid(...dimensions))return json({error:"FORMAT"},415);
  const text=new TextDecoder("latin1").decode(bytes);
  if((ext==="png"&&text.includes("acTL"))||(ext==="webp"&&(text.includes("ANIM")||text.includes("ANMF"))))return json({error:"FORMAT"},415);
  let output:Uint8Array;
  try {
    output=ImageMagick.read(bytes,image=>{
      image.autoOrient();
      if(!valid(image.width,image.height))throw Error("IMAGE_DIMENSIONS");
      let result:Uint8Array|null=null;
      // Remove embedded metadata before publishing branding assets.
      image.strip();
      image.quality=90;
      image.write(key==="favicon_url"?MagickFormat.Png:MagickFormat.WebP,data=>{result=Uint8Array.from(data);});
      if(!result)throw Error("IMAGE_ENCODE");
      return result;
    });
  }catch{return json({error:"FORMAT"},415);}
  if(output.byteLength<1||output.byteLength>MAX)return json({error:"SIZE"},413);
  const outExt=key==="favicon_url"?"png":"webp",outMime="image/"+outExt;
  if(!contentMatches(output,outMime))return json({error:"FORMAT"},415);
  const url=Deno.env.get("SUPABASE_URL")??"",role=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")??"";
  if(!url||!role)return json({error:"UNAVAILABLE"},503);
  if(!await canUploadPortalAsset(key,permission=>hasCurrentPermission(auth,permission)))return deniedResponse();
  const admin=createClient(url,role,{auth:{persistSession:false,autoRefreshToken:false}});
  const path=portalAssetPath(key as PortalAssetKey,crypto.randomUUID(),outExt);
  const {error}=await admin.storage.from("portal-assets").upload(path,output,{upsert:false,contentType:outMime,cacheControl:"3600"});
  if(error)return json({error:"STORAGE"},503);
  return json({path:"/storage/v1/object/public/portal-assets/"+path});
}));
