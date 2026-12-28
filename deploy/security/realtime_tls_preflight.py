#!/usr/bin/env python3
"""Read only effective Compose JSON; fail closed without printing values."""
import json,re,sys
def require(x):
    if not x:raise ValueError("Realtime TLS configuration mismatch")
def check(c):
    name=c["name"]
    require(re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,62}",name))
    s=c["services"]
    rt=s["realtime"];owner=s["realtime-tls"];gw=s["api-gw"]
    require(rt["image"]=="supabase/realtime:v2.190.20")
    require(owner["image"]==gw["image"]=="envoyproxy/envoy:v1.39.6")
    require(rt["network_mode"]=="service:realtime-tls" and not rt.get("ports") and not rt.get("networks"))
    require(owner.get("network_mode") is None and not owner.get("ports"))
    require(not rt.get("privileged",False) and not owner.get("privileged",False))
    require(not rt.get("cap_add") and not owner.get("cap_add"))
    require("NET_ADMIN" in rt.get("cap_drop",[]) and "ALL" in owner.get("cap_drop",[]))
    require(rt.get("restart")=="no" and owner.get("restart")=="no")
    require(rt["entrypoint"]==["/bin/sh","/spark-realtime-gate.sh"] and rt["command"]==["/app/bin/server"])
    require(rt["depends_on"]["realtime-tls"]["condition"]=="service_started")
    require(str(rt["environment"]["PORT"])=="4000" and rt["environment"]["REALTIME_IP_VERSION"]=="ipv4")
    require(rt["environment"]["GEN_RPC_SOCKET_IP"]=="127.0.0.1" and rt["environment"]["CLUSTER_STRATEGIES"]=="")
    require(owner.get("pull_policy")=="never" and owner.get("read_only") is True)
    require(re.fullmatch(r"[1-9][0-9]*:[1-9][0-9]*",owner.get("user","")))
    require(any(x in ("no-new-privileges:true","no-new-privileges") for x in owner.get("security_opt",[])))
    require(owner["entrypoint"]==["envoy"] and owner["command"]==["-c","/etc/envoy/realtime-tls.yaml","--log-level","warning"])
    require(set(owner.get("networks",[])) & set(gw.get("networks",[])))
    def target(service):
        return {v["target"]:v for v in service.get("volumes",[])}
    mounts=target(rt)
    for path in ("/spark-realtime-gate.sh","/spark-realtime-attest"):
        require(mounts[path]["type"]=="bind" and mounts[path].get("read_only"))
    require(mounts["/spark-realtime-attest"]["source"]=="/run/spark/realtime-tls/"+name+"/attestation")
    mounts=target(owner)
    require(set(mounts)=={"/etc/envoy/realtime-tls.yaml","/etc/envoy/spark-realtime-tls/service.crt","/etc/envoy/spark-realtime-tls/service.key"})
    require(all(v["type"]=="bind" and v.get("read_only") for v in mounts.values()))
    gm=target(gw)
    for path in ("/etc/envoy/cds.yaml","/etc/envoy/spark-realtime-trust/ca.crt"):
        require(gm[path]["type"]=="bind" and gm[path].get("read_only"))
    require(not any("spark-realtime-tls/service.key" in p for p in gm))
    require(gw["depends_on"]["realtime-tls"]["condition"]=="service_started")
if __name__=="__main__":
    try:check(json.load(sys.stdin))
    except (ValueError,TypeError,KeyError,AttributeError):
        print("REFUSED: Realtime TLS effective configuration mismatch",file=sys.stderr);raise SystemExit(1)
    print("REALTIME_TLS_EFFECTIVE_CONFIG_OK")
