#!/usr/bin/env python3
"""Stage a second TLS-only listener beside the existing Spark Envoy listener.
Preserve existing Spark-specific routing and filters verbatim; refuse unknown
listener layout. This does not start/restart a service or disable HTTP.
"""
import argparse
import pathlib
import re
import sys

CERT='/etc/envoy/spark-internal-tls/service.crt'
KEY='/etc/envoy/spark-internal-tls/service.key'
TLS_CHAIN="""      - transport_socket:
          name: envoy.transport_sockets.tls
          typed_config:
            '@type': type.googleapis.com/envoy.extensions.transport_sockets.tls.v3.DownstreamTlsContext
            common_tls_context:
              tls_params:
                tls_minimum_protocol_version: TLSv1_2
                tls_maximum_protocol_version: TLSv1_3
                cipher_suites:
                  - ECDHE-ECDSA-AES128-GCM-SHA256
                  - ECDHE-ECDSA-AES256-GCM-SHA384
                  - ECDHE-RSA-AES128-GCM-SHA256
                  - ECDHE-RSA-AES256-GCM-SHA384
              tls_certificates:
                - certificate_chain:
                    filename: /etc/envoy/spark-internal-tls/service.crt
                  private_key:
                    filename: /etc/envoy/spark-internal-tls/service.key
        filters:
"""

def once(data,old,new):
    if data.count(old)!=1:
        raise ValueError('Missing or ambiguous listener anchor')
    return data.replace(old,new,1)

def stage(text):
    if not text.startswith("resources:\n  - '@type': type.googleapis.com/envoy.config.listener.v3.Listener\n"):
        raise ValueError('Unexpected LDS shape')
    if len(re.findall(r"(?m)^  - ",text))!=1:
        raise ValueError('Expected exactly one listener; do not overwrite existing TLS configuration')
    if 'transport_socket:' in text or 'port_value: 8443' in text or 'name: spark_internal_tls' in text:
        raise ValueError('Existing transport configuration requires review')
    body=text[len('resources:\n'):].rstrip()+'\n'
    tls=once(body,'    name: supabase\n','    name: spark_internal_tls\n')
    tls=once(tls,'        port_value: 8000\n','        port_value: 8443\n')
    tls=once(tls,'      - filters:\n',TLS_CHAIN)
    return 'resources:\n'+body+'\n'+tls

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('source',type=pathlib.Path)
    parser.add_argument('destination',type=pathlib.Path)
    args=parser.parse_args()
    try:
        # Never silently overwrite or follow a destination link.
        result=stage(args.source.read_text(encoding='utf-8'))
        with args.destination.open('x',encoding='utf-8') as stream: stream.write(result)
    except (OSError,ValueError) as err:
        print('REFUSED: '+str(err),file=sys.stderr)
        raise SystemExit(1)
if __name__=='__main__': main()
