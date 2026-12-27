import postgres from "npm:postgres@3.4.7";
type WorkerRole="spark_password_gateway"|"spark_account_flow"|"spark_sms_handoff";
export function authDbConnection(scopedUrl:string,role:WorkerRole) {
  const mode=Deno.env.get("SPARK_SCOPED_DB_REQUIRED");
  if(mode!==undefined&&mode!=="true"&&mode!=="false")throw new Error("SCOPED_DB_POLICY_INVALID");
  const required=mode==="true";
  const caB64=Deno.env.get("SPARK_SCOPED_DB_CA_B64")||"";
  const host=Deno.env.get("SPARK_SCOPED_DB_HOST")||"db";
  const options={max:1,prepare:false,connect_timeout:5,idle_timeout:20};
  if(scopedUrl&&!required)throw new Error("SCOPED_DB_POLICY_REQUIRED");
  if(required){
    if(!scopedUrl||!caB64||caB64.length>16384)throw new Error("SCOPED_DB_CONFIG_UNAVAILABLE");
    const ca=atob(caB64),url=new URL(scopedUrl);
    // DNS only: the pinned database driver must verify the exact server name.
    if(!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(host)||/^[\d.]+$/.test(host)
        ||!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n?$/.test(ca)
        ||!["postgres:","postgresql:"].includes(url.protocol)||url.username!==role||!url.password
        ||url.hostname!==host||url.port!=="5432"||url.pathname!=="/postgres"||url.search||url.hash)
      throw new Error("SCOPED_DB_CONFIG_INVALID");
    return {db:postgres(scopedUrl,{...options,ssl:{ca,rejectUnauthorized:true,servername:host,minVersion:"TLSv1.2"}}),scoped:true};
  }
  // Existing installs use this only until the explicitly coordinated role
  // cutover. The main router removes this variable when scope is required.
  const legacy=Deno.env.get("SUPABASE_DB_URL")||"";
  return {db:legacy?postgres(legacy,options):null,scoped:false};
}
