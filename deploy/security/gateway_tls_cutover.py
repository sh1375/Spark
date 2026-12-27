#!/usr/bin/env python3
"""Stage exact host-loopback Spark ingress and scheduled HTTP clients for TLS.
Never edits live configs. The operator validates nginx -t/systemd and health
before replacement; no TLS downgrade or insecure certificate option is emitted.
"""
import argparse
from pathlib import Path
import re

PORTS={"8443","18443"}
PROXY=re.compile(r"(?m)^(?P<indent>[ \t]*)proxy_pass[ \t]+http://(?:127\.0\.0\.1|localhost):8000(?P<uri>[^;\s]*);(?P<tail>[ \t]*(?:\#[^\n]*)?)$")
RESIDUAL=re.compile(r"(?m)^[ \t]*proxy_pass\s+http://(?:127\.0\.0\.1|localhost):8000(?:[/;\s]|$)")
CRON=re.compile(r"(?m)^ExecStart=(?P<cmd>/usr/bin/curl\s+[^\n]*?)http://(?:127\.0\.0\.1|localhost):8000(?P<path>/functions/v1/[a-z0-9-]+)(?=\s|$)")
def checked(port,ca):
    if str(port) not in PORTS or not re.fullmatch(r"/(?:[A-Za-z0-9_.-]+/)*[A-Za-z0-9_.-]+\.crt",str(ca)) or ".." in Path(ca).parts:
        raise ValueError("Unsafe loopback TLS port or trusted CA path")
    return str(port),str(ca)
def nginx(text,port,ca):
    port,ca=checked(port,ca)
    def replace(m):
        i=m.group("indent")
        return "\n".join([f"{i}proxy_pass https://127.0.0.1:{port}{m.group('uri')};{m.group('tail')}",
            f"{i}proxy_ssl_server_name on;",f"{i}proxy_ssl_name api-gw;",
            f"{i}proxy_ssl_verify on;",f"{i}proxy_ssl_verify_depth 2;",
            f"{i}proxy_ssl_trusted_certificate {ca};",f"{i}proxy_ssl_protocols TLSv1.2 TLSv1.3;"])
    updated,n=PROXY.subn(replace,text)
    if n==0 or RESIDUAL.search(updated):
        raise ValueError("Expected complete literal gateway proxy conversion; inspect unsupported directives")
    return updated,n
def systemd(text,port,ca):
    port,ca=checked(port,ca)
    for line in text.splitlines():
        if line.startswith("ExecStart=") and re.search(r"(?:(?:^|\s)(?:-[A-Za-z]*[kL][A-Za-z]*|--insecure|--cacert|--proto|--location|--proxy|--noproxy)(?:=|\s|$))",line):
            raise ValueError("Unsafe or already configured cron curl")
    def replace(m):
        command=m.group("cmd")
        cmd=command.replace("/usr/bin/curl","/usr/bin/curl --noproxy 127.0.0.1 --cacert "+ca+" --proto '=https'",1)
        return f"ExecStart={cmd}https://127.0.0.1:{port}{m.group('path')}"
    updated,n=CRON.subn(replace,text)
    if n==0 or re.search(r"(?m)^ExecStart=.*http://(?:127\.0\.0\.1|localhost):8000(?:[/\s]|$)",updated):
        raise ValueError("Expected complete literal gateway curl conversion")
    return updated,n
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("kind",choices=["nginx","systemd"])
    parser.add_argument("source",type=Path);parser.add_argument("destination",type=Path)
    parser.add_argument("--port",required=True);parser.add_argument("--ca",required=True)
    arg=parser.parse_args()
    render=nginx if arg.kind=="nginx" else systemd
    data,n=render(arg.source.read_text(encoding="utf-8"),arg.port,arg.ca)
    with arg.destination.open("x",encoding="utf-8") as f:f.write(data)
    print(f"STAGED {n} gateway client(s); validate full configuration before deployment")
if __name__=="__main__":main()
