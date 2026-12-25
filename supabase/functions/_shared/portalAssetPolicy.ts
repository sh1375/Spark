export type PortalAssetKey="logo_url"|"mobile_logo_url"|"favicon_url"|"minutes_logo_url";
const permissions:Record<PortalAssetKey,string>={
  logo_url:"config_platform.appearance",
  mobile_logo_url:"config_platform.appearance",
  favicon_url:"config_platform.appearance",
  minutes_logo_url:"config_modules.minutes_config",
};
export function portalAssetPermission(key:unknown):string|null{
  return typeof key==="string"&&Object.prototype.hasOwnProperty.call(permissions,key)?permissions[key as PortalAssetKey]:null;
}
export async function canUploadPortalAsset(key:unknown,check:(permission:string)=>Promise<boolean>):Promise<boolean>{
  const permission=portalAssetPermission(key);
  return permission!==null&&await check("config_view")&&await check(permission);
}
export function portalAssetPath(key:PortalAssetKey,id:string,ext:"png"|"webp"):string{
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)||!["png","webp"].includes(ext)||!portalAssetPermission(key))throw Error("INVALID_PORTAL_ASSET_PATH");
  return key==="minutes_logo_url"?"minutes/logo/"+id+"."+ext:key+"-"+id+"."+ext;
}
