#!/usr/bin/env python3
"""No system writes; test the narrow renderer with representative vhosts."""
from route import render,blocks,GUARDED,LOG_OFF,TLS_SET,TLS_GATE,has_tls_gate
vhost="""server {
    listen 443 ssl;
    location ^~ /realtime/v1/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
    }
    location ^~ /storage/v1/ {
        proxy_pass http://127.0.0.1:8000;
    }
}
"""
updated, count=render(vhost)
assert count==1
expected=vhost.replace("        proxy_pass http://127.0.0.1:8000;","        "+TLS_SET+"\n        "+TLS_GATE+"\n        access_log off;\n        proxy_pass http://127.0.0.1:8098;",1)
assert updated==expected,(updated,expected)
assert render(updated)==(updated,1)
assert all(GUARDED.search(body) and LOG_OFF.search(body) and has_tls_gate(body) for _,_,body in blocks(updated))
for malformed in (vhost.replace("location ^~ /realtime/v1/","location /realtime/v1/"),vhost.replace("proxy_pass http://127.0.0.1:8000;","proxy_pass http://elsewhere:4000;",1)):
    try: render(malformed)
    except SystemExit: pass
    else: raise AssertionError("unrecognized route accepted")
mixed = vhost.replace("listen 443 ssl;", "listen 80;")+vhost
secure, n = render(mixed)
assert n==2 and render(secure)==(secure,2)
assert secure.count(TLS_GATE)==2
assert secure.count("location ^~ /storage/v1/")==2
assert "$http_x_forwarded_proto" not in secure
assert "return 301" not in secure
try: render(secure.replace(TLS_GATE, 'if ($spark_realtime_transport = "wrong") { return 200; }', 1))
except SystemExit: pass
else: raise AssertionError("unrecognized transport gate accepted")
# Exercise actual online-manager upgrade transformer (including upload-only)
# against synthetic files, never touching the active Nginx configuration.
import os, subprocess, sys, tempfile
from pathlib import Path
manager = Path(__file__).resolve().parents[1]/"spark-cli/lib/same-origin.sh"
source = manager.read_text()
python_source = source.split("python3 - <<'PY'\n",1)[1].split("\nPY\n",1)[0]
with tempfile.TemporaryDirectory() as directory:
    fixture=Path(directory)/"spark.conf"
    def upgrade(text):
        fixture.write_text(text)
        env=dict(os.environ, NGINX_FILE=str(fixture),APP_DOMAIN_ENV="spark.test",UPLOAD_ONLY="1")
        subprocess.run([sys.executable,"-c",python_source],env=env,check=True)
        return fixture.read_text()
    online=upgrade(mixed)
    assert online.count(TLS_GATE)==2 and upgrade(online)==online
    assert online.count("location ^~ /storage/v1/")==2
    assert "return 301" not in online
    airgap=vhost.replace("listen 443 ssl;","listen 80;")
    assert TLS_GATE not in upgrade(airgap)
print("REALTIME_ROUTE_UNIT_PASS")
