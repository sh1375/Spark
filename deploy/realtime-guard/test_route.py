#!/usr/bin/env python3
"""No system writes; test the narrow renderer with representative vhosts."""
from route import render,blocks,GUARDED,LOG_OFF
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
expected=vhost.replace("        proxy_pass http://127.0.0.1:8000;","        access_log off;\n        proxy_pass http://127.0.0.1:8098;",1)
assert updated==expected,(updated,expected)
assert render(updated)==(updated,1)
assert all(GUARDED.search(body) and LOG_OFF.search(body) for _,_,body in blocks(updated))
for malformed in (vhost.replace("location ^~ /realtime/v1/","location /realtime/v1/"),vhost.replace("proxy_pass http://127.0.0.1:8000;","proxy_pass http://elsewhere:4000;",1)):
    try: render(malformed)
    except SystemExit: pass
    else: raise AssertionError("unrecognized route accepted")
assert render(vhost+vhost)[1]==2
print("REALTIME_ROUTE_UNIT_PASS")
