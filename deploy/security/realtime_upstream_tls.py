#!/usr/bin/env python3
"""Stage only the current Envoy Realtime cluster for verified TLS transport."""
import argparse
from pathlib import Path
import re
import sys

TLS="""    transport_socket:
      name: envoy.transport_sockets.tls
      typed_config:
        '@type': type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.UpstreamTlsContext
        sni: realtime-tls
        common_tls_context:
          tls_params:
            tls_minimum_protocol_version: TLSv1_2
            tls_maximum_protocol_version: TLSv1_3
            cipher_suites:
              - ECDHE-ECDSA-AES128-GCM-SHA256
              - ECDHE-ECDSA-AES256-GCM-SHA384
              - ECDHE-RSA-AES128-GCM-SHA256
              - ECDHE-RSA-AES256-GCM-SHA384
          validation_context:
            trusted_ca:
              filename: /etc/envoy/spark-realtime-trust/ca.crt
            match_typed_subject_alt_names:
              - san_type: DNS
                matcher:
                  exact: realtime-tls
"""
def stage(text):
    pattern=re.compile(r"(?ms)^  - '@type': type\.googleapis\.com/envoy\.config\.cluster\.v3\.Cluster\n    name: realtime\n.*?(?=^  - |\Z)")
    found=list(pattern.finditer(text))
    if len(found)!=1:
        raise ValueError("Unexpected Realtime cluster")
    def replace(match):
        c=match.group()
        if any(s in c for s in ("transport_socket:","transport_socket_matches:")) or c.count("socket_address:")!=1:
            raise ValueError("Unexpected existing Realtime transport")
        # The official self-hosted Compose service can be addressed either by
        # its service alias or its fixed container DNS name. Both are exact
        # legacy endpoints; unknown hosts and ports remain rejected.
        expected = [f"                    address: {host}\n                    port_value: 4000\n"
                    for host in ("realtime", "realtime-dev.supabase-realtime")]
        matched = [endpoint for endpoint in expected if c.count(endpoint) == 1]
        if len(matched)!=1 or c.count("    type: STRICT_DNS\n")!=1 or "dns_lookup_family:" in c:
            raise ValueError("Unexpected Realtime upstream endpoint/DNS policy")
        raw=matched[0]
        c=c.replace("    type: STRICT_DNS\n","    type: STRICT_DNS\n    dns_lookup_family: V4_ONLY\n",1)
        return c.replace(raw,"                    address: realtime-tls\n                    port_value: 5444\n",1).replace("    name: realtime\n","    name: realtime\n"+TLS,1)
    return pattern.sub(replace,text,count=1)
if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("source",type=Path);p.add_argument("destination",type=Path)
    a=p.parse_args()
    try:
        data=stage(a.source.read_text(encoding="utf-8"))
        with a.destination.open("x",encoding="utf-8") as f:f.write(data)
    except (ValueError,OSError) as exc:
        print("REFUSED: "+str(exc),file=sys.stderr);raise SystemExit(1)
