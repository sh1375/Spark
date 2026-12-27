#!/usr/bin/env python3
"""Stage narrowly scoped hostssl rules ahead of an existing pg_hba.conf.
Existing roles/rules unchanged. Never edit a live database or infer trusted IPs.
"""
import argparse,ipaddress,pathlib
ROLES='spark_password_gateway,spark_account_flow,spark_sms_handoff'
MARKER='# SPARK_SCOPED_AUTH_TLS_V1'

def render(original, networks):
    if MARKER in original: raise ValueError('Existing scoped rule set requires review')
    if not networks: raise ValueError('At least one explicitly approved Edge subnet is required')
    parsed=[]
    for item in networks.split(','):
        network=ipaddress.ip_network(item,strict=True)
        if str(network)!=item or network.prefixlen==0:
            raise ValueError('Refuse wildcard/noncanonical peer network')
        if item not in parsed: parsed.append(item)
    rules=[MARKER]+[f'hostssl postgres {ROLES} {item} scram-sha-256' for item in parsed]
    rules += [f'local all {ROLES} reject',f'host all {ROLES} 0.0.0.0/0 reject',f'host all {ROLES} ::/0 reject','# END SPARK_SCOPED_AUTH_TLS_V1','']
    return '\n'.join(rules)+'\n'+original

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('source',type=pathlib.Path)
    parser.add_argument('destination',type=pathlib.Path)
    parser.add_argument('--approved-edge-cidrs',required=True)
    opt=parser.parse_args()
    data=render(opt.source.read_text(),opt.approved_edge_cidrs)
    with opt.destination.open('x') as out:out.write(data)
if __name__=='__main__':main()
