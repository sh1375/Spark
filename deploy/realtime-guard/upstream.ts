// Keep every guard upstream on the same operator-selected, loopback-only
// TLS listener. Port 18443 supports hosts where 8443 is already in use.
const KEYS=["SPARK_RT_AUTH_URL","SPARK_RT_WEBSOCKET_UPSTREAM","SPARK_RT_BROADCAST_UPSTREAM"] as const;
export type GatewayEnv = (key:string)=>string;
export function gatewayEndpointReader(env:GatewayEnv) {
  const configuredPort=env("SPARK_RT_GATEWAY_TLS_PORT");
  if(configuredPort && !["8443","18443"].includes(configuredPort)) {
    throw new Error("invalid gateway TLS port");
  }
  const tlsMode=Boolean(configuredPort)||KEYS.some(key=>env(key).startsWith("https:"));
  const origin=tlsMode?`https://127.0.0.1:${configuredPort||"8443"}`:"http://127.0.0.1:8000";
  return (key:string,fallback:string):URL=>{
    if(!(KEYS as readonly string[]).includes(key)) throw new Error("unknown upstream");
    const path=new URL(fallback).pathname;
    const value=new URL(env(key)||new URL(path,origin).href);
    if(value.origin!==origin||value.pathname!==path||value.username||value.password||value.search||value.hash) {
      throw new Error("insecure or unexpected internal endpoint");
    }
    return value;
  };
}
