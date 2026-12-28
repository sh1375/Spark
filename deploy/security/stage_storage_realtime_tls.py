#!/usr/bin/env python3
"""Stage both new internal TLS legs in one reviewed active Envoy CDS file."""
import argparse
from pathlib import Path
import sys
from envoy_internal_tls import stage_storage_cluster
from realtime_upstream_tls import stage as stage_realtime

def stage(source):
    # Both single-leg stagers preserve all unrelated resources, including the
    # already deployed Auth TLS cluster and any Spark-specific policy.
    return stage_realtime(stage_storage_cluster(source))

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source",type=Path);parser.add_argument("destination",type=Path)
    args=parser.parse_args()
    try:
        combined=stage(args.source.read_text(encoding="utf-8"))
        with args.destination.open("x",encoding="utf-8") as f:f.write(combined)
    except (ValueError,OSError) as exc:
        print("REFUSED: "+str(exc),file=sys.stderr);raise SystemExit(1)
