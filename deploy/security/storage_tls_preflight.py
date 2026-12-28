#!/usr/bin/env python3
"""Read only effective Compose JSON on stdin. Never print its secret fields."""
import json
import re
import sys

def require(condition):
    if not condition:
        raise ValueError("Storage TLS effective configuration mismatch")

def check(compose):
    services=compose["services"]
    storage=services["storage"]
    side=services["storage-tls"]
    gateway=services["api-gw"]
    require(storage["image"]=="supabase/storage-api:v1.112.8")
    require(gateway["image"]==side["image"]=="envoyproxy/envoy:v1.39.6")
    require(not storage.get("network_mode") and not storage.get("ports"))
    require(storage["environment"].get("SERVER_HOST")=="127.0.0.1")
    require(storage["environment"].get("HOST")=="127.0.0.1")
    require(storage["healthcheck"]["test"]==["CMD","wget","--no-verbose","--tries=1","--spider","http://127.0.0.1:5000/status"])
    require(side["network_mode"]=="service:storage")
    require(not side.get("ports") and not side.get("environment"))
    require(side.get("pull_policy")=="never" and side.get("privileged",False) is False)
    require(bool(re.fullmatch(r"[1-9][0-9]*:[1-9][0-9]*",side.get("user",""))))
    require(side.get("read_only") is True and "ALL" in side.get("cap_drop",[]))
    require(not side.get("cap_add"))
    require(any(x in ("no-new-privileges:true","no-new-privileges") for x in side.get("security_opt",[])))
    require(set(storage.get("networks",[])) & set(gateway.get("networks",[])))
    require(side["entrypoint"]==["envoy"] and side["command"]==["-c","/etc/envoy/storage-tls.yaml","--log-level","warning"])
    require(side["depends_on"]["storage"]["condition"]=="service_healthy" and side["depends_on"]["storage"]["restart"] is True)
    def targets(service):
        return {v["target"]:v for v in service.get("volumes",[])}
    side_paths=targets(side)
    require(set(side_paths)=={"/etc/envoy/storage-tls.yaml","/etc/envoy/spark-storage-tls/service.crt","/etc/envoy/spark-storage-tls/service.key"})
    require(all(v.get("read_only") and v["type"]=="bind" for v in side_paths.values()))
    gateway_paths=targets(gateway)
    for path in ("/etc/envoy/cds.yaml","/etc/envoy/spark-storage-trust/ca.crt"):
        require(gateway_paths[path].get("read_only") and gateway_paths[path]["type"]=="bind")
    require(not any("spark-storage-tls/service.key" in p for p in gateway_paths))
    require(gateway["depends_on"]["storage-tls"]["condition"]=="service_started")

if __name__=="__main__":
    try:
        check(json.load(sys.stdin))
    except (ValueError,TypeError,KeyError,AttributeError):
        print("REFUSED: Storage TLS effective configuration does not satisfy the isolated listener contract",file=sys.stderr)
        raise SystemExit(1)
    print("STORAGE_TLS_EFFECTIVE_CONFIG_OK")
