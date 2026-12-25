"""Bounded diagnostic of real disposable Edge runtime; NOT acceptance result."""
import json, os, re, sys, time, urllib.request, urllib.error

base="http://gateway:8000"
direct="http://edge:9000"
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),type("NoRedirect",(urllib.request.HTTPRedirectHandler,),{"redirect_request":lambda *args,**kwargs:None})())

def probe(url,method,headers,body=None):
    try:
        req=urllib.request.Request(url,body,headers,method=method)
        with opener.open(req,timeout=6) as r:
            return r.status,r.read(4096)
    except urllib.error.HTTPError as e:
        return e.code,e.read(4096)
    except Exception as e:
        return 0,type(e).__name__.encode()
def safe_reason(body):
    try:
        obj=json.loads(body)
        for k in ("code","error_code","error","msg","message"):
            v=obj.get(k)
            if isinstance(v,str) and re.fullmatch(r"[A-Za-z0-9_. -]{1,100}",v):
                return v
    except Exception:
        pass
    return "(no safe diagnostic code)"
def wait(label,fn,expected,max_attempts):
    status=0
    reason=""
    for _ in range(max_attempts):
        status,body=fn()
        if status in expected:
            print(f"EDGE_FIXTURE_READY {label} HTTP={status} (readiness only)")
            return
        reason=safe_reason(body)
        time.sleep(2)
    raise SystemExit(f"EDGE_FIXTURE_NOT_READY {label} HTTP={status} code={reason}")

phase=sys.argv[1]
if phase=="startup":
    headers={"apikey":os.environ["FIXTURE_ANON"],"Origin":base,"Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"apikey,authorization,content-type"}
    wait("direct-options",lambda:probe(direct+"/minutes-attachment-upload","OPTIONS",headers),(200,204),30)
    wait("gateway-options",lambda:probe(base+"/functions/v1/minutes-attachment-upload","OPTIONS",headers),(200,204),10)
    headers={"apikey":os.environ["FIXTURE_ANON"],"Origin":base,"Content-Type":"application/json"}
    wait("gateway-anonymous",lambda:probe(base+"/functions/v1/minutes-attachment-upload","POST",headers,b"{}"),(401,403),10)
elif phase=="authenticated":
    fixture=json.load(sys.stdin)
    headers={"apikey":fixture["anon_key"],"Authorization":"Bearer "+fixture["owner_token"],"Origin":base,"Content-Type":"application/json"}
    # A fully-authorized real user reaching the function must fail only its
    # multipart validation, not Auth/worker startup. No records are created.
    wait("gateway-authorized-invalid-body",lambda:probe(base+"/functions/v1/minutes-attachment-upload","POST",headers,b"{}"),(415,),10)
else:
    raise SystemExit(64)
