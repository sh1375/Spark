import test from "node:test";
import assert from "node:assert/strict";
import { gatewayEndpointReader } from "../../deploy/realtime-guard/upstream.ts";
const key="SPARK_RT_AUTH_URL",fallback="http://127.0.0.1:8000/rest/v1/rpc/spark_realtime_authorize_v1";
const env=(o:Record<string,string>)=>(k:string)=>o[k]||"";
test("strict loopback legacy endpoint cannot be redirected externally",()=>{
  assert.equal(gatewayEndpointReader(env({}))(key,fallback).href,fallback);
  assert.throws(()=>gatewayEndpointReader(env({[key]:"http://external.invalid/rest/v1/rpc/spark_realtime_authorize_v1"}))(key,fallback));
});
test("alternate loopback TLS listener uses exact path across all upstreams",()=>{
  const read=gatewayEndpointReader(env({SPARK_RT_GATEWAY_TLS_PORT:"18443"}));
  assert.equal(read(key,fallback).origin,"https://127.0.0.1:18443");
  assert.equal(read("SPARK_RT_WEBSOCKET_UPSTREAM","http://127.0.0.1:8000/realtime/v1/websocket").href,"https://127.0.0.1:18443/realtime/v1/websocket");
  assert.throws(()=>gatewayEndpointReader(env({SPARK_RT_GATEWAY_TLS_PORT:"18443",[key]:fallback}))(key,fallback));
  assert.throws(()=>gatewayEndpointReader(env({SPARK_RT_GATEWAY_TLS_PORT:"18443",[key]:"https://127.0.0.1:8443/rest/v1/rpc/spark_realtime_authorize_v1"}))(key,fallback));
  assert.throws(()=>gatewayEndpointReader(env({SPARK_RT_GATEWAY_TLS_PORT:"18443",[key]:"https://127.0.0.1:18443/other"}))(key,fallback));
  assert.throws(()=>gatewayEndpointReader(env({SPARK_RT_GATEWAY_TLS_PORT:"8098"})));
});
