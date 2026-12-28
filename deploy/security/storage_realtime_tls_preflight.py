#!/usr/bin/env python3
"""Verify both transport overlays share the exact complete staged CDS.
Effective Compose is read only from stdin and never displayed.
"""
import argparse,json,sys
from pathlib import Path
from storage_tls_preflight import check as check_storage
from realtime_tls_preflight import check as check_realtime
from stage_storage_realtime_tls import stage

def require(value):
    if not value:raise ValueError("Combined transport configuration mismatch")

def check(compose,source,cds):
    check_storage(compose)
    check_realtime(compose)
    require(source.is_file() and cds.is_file() and not source.is_symlink() and not cds.is_symlink())
    original=source.read_text(encoding="utf-8")
    require(cds.read_text(encoding="utf-8")==stage(original))
    mounts=compose["services"]["api-gw"]["volumes"]
    target="/etc/envoy/cds.yaml"
    configured=[v for v in mounts if v.get("target")==target]
    require(len(configured)==1 and Path(configured[0]["source"]).resolve()==cds.resolve())
    # Existing Auth transport remains present, and its distinct CA mount may
    # not be accidentally removed while applying the two new overlays.
    auth_ca="/etc/envoy/spark-auth-trust/ca.crt"
    if auth_ca in original:
        auth_mounts=[v for v in mounts if v.get("target")==auth_ca]
        require(len(auth_mounts)==1 and auth_mounts[0].get("type")=="bind" and auth_mounts[0].get("read_only") is True)

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source",type=Path,required=True)
    parser.add_argument("--cds",type=Path,required=True)
    args=parser.parse_args()
    try:check(json.load(sys.stdin),args.source,args.cds)
    except (ValueError,OSError,TypeError,KeyError,AttributeError):
        print("REFUSED: combined Storage/Realtime TLS effective configuration mismatch",file=sys.stderr)
        raise SystemExit(1)
    print("STORAGE_REALTIME_TLS_COMBINED_CONFIG_OK")
