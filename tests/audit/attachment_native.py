"""Native HTTP acceptance against synthetic fixture only: executed by attachment_native.sh.
FIXTURE fields: anon_key, owner_token, outsider_token, owner_id, outsider_id,
minute_id, task_id, gateway_port (optional default 8000), origin (optional).
Both accounts must have FULL access on the isolated stack, emails
spark-attachment-owner@example.invalid and spark-attachment-outsider@example.invalid.
Only owner may access the synthetic draft minute and task. No production data.
"""
import base64, json, os, sys, urllib.request, urllib.error, urllib.parse, uuid, secrets
from typing import Optional

def checked_uuid(v):
    assert isinstance(v, str) and str(uuid.UUID(v)) == v
    return v

owner=checked_uuid(FIXTURE["owner_id"])
outsider=checked_uuid(FIXTURE["outsider_id"])
minute=checked_uuid(FIXTURE["minute_id"])
task=checked_uuid(FIXTURE["task_id"])
assert owner != outsider
for k in ("owner_token","outsider_token","anon_key"):
    assert isinstance(FIXTURE[k],str) and FIXTURE[k] and len(FIXTURE[k]) < 20000
base="http://"+sys.argv[1]+":"+str(int(FIXTURE.get("gateway_port",8000)))
origin=FIXTURE.get("origin",base)
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}),type("NoRedirect",(urllib.request.HTTPRedirectHandler,),{"redirect_request":lambda *args,**kwargs:None})())

def req(method,path,actor=None,data=None,headers=None):
    assert path.startswith("/") and not path.startswith("//") and "token=" not in path
    h={"apikey":FIXTURE["anon_key"],"Origin":origin}
    if actor is not None: h["Authorization"]="Bearer "+FIXTURE[actor+"_token"]
    h.update(headers or {})
    if isinstance(data,dict):
        h["Content-Type"]="application/json"
        data=json.dumps(data).encode()
    try:
        with opener.open(urllib.request.Request(base+path,data,h,method=method),timeout=30) as r:
            return r.status,r.read()
    except urllib.error.HTTPError as e:
        return e.code,e.read()

def ok(result,label):
    status,body=result
    if not 200<=status<300: raise AssertionError(f"{label}: HTTP {status}")
    return body
def denied(result,label):
    status,body=result
    assert 400<=status<500, f"{label}: HTTP {status}"
def rpc(name,actor,body):
    return req("POST","/rest/v1/rpc/"+name,actor,body)
def actor_check(actor,uid):
    profile=json.loads(ok(req("GET","/auth/v1/user",actor),actor+" auth"))
    assert profile["id"]==uid and profile["email"]==f"spark-attachment-{actor}@example.invalid", "synthetic actor identity required"
    state=json.loads(ok(rpc("get_my_auth_access_state",actor,{}),actor+" session"))
    assert state["access_level"]=="FULL" and state["user_id"]==uid
actor_check("owner",owner)
actor_check("outsider",outsider)

# Actual private storage reads: authenticated endpoint; do not generate signed URLs.
def obj(bucket,path,actor=None):
    return req("GET","/storage/v1/object/authenticated/"+bucket+"/"+urllib.parse.quote(path,safe="/"),actor)
def minute_upload(actor, content, claimed=None):
    original="asvs-fixture.txt"
    metadata=dict(minute_id=minute,agenda_result_id=None,decision_id=None,
        original_filename=original,mime_type="text/plain",size_bytes=len(content) if claimed is None else claimed,
        description=None,attachment_kind="general",revision_number=None)
    b="asvs"+secrets.token_hex(16)
    raw=(f"--{b}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{original}\"\r\nContent-Type: text/plain\r\n\r\n".encode()+content+
      f"\r\n--{b}\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n".encode()+json.dumps(metadata).encode()+f"\r\n--{b}--\r\n".encode())
    return req("POST","/functions/v1/minutes-attachment-upload",actor,raw,{"Content-Type":"multipart/form-data; boundary="+b})
payload=(b"Spark native attachment acceptance\n"+secrets.token_hex(24).encode()+b"\n") * 16000
# Real >1 MiB request detects the historical Nginx body cap.
assert 1024*1024 < len(payload) < 20*1024*1024
denied(minute_upload(None,payload),"anonymous minute write")
denied(minute_upload("outsider",payload),"outsider minute write")
denied(minute_upload("owner",payload,claimed=len(payload)+1),"wrong size minute write")
result=json.loads(ok(minute_upload("owner",payload),"authorized minute write"))
assert set(result)=={"attachment_id"}, "no signed URL or capability may be returned"
attachment=checked_uuid(result["attachment_id"])
ok(rpc("finalize_minutes_attachment","owner",{"p_attachment_id":attachment}),"finalize minute")
path=json.loads(ok(rpc("get_minutes_attachment_signed_url","owner",{"p_attachment_id":attachment}),"minute read authorization"))
assert isinstance(path,str) and path and "://" not in path and "?" not in path
denied(rpc("get_minutes_attachment_signed_url","outsider",{"p_attachment_id":attachment}),"outsider minute RPC")
assert ok(obj("minutes-attachments",path,"owner"),"authenticated minute bytes")==payload
denied(obj("minutes-attachments",path,None),"anonymous minute read")
denied(obj("minutes-attachments",path,"outsider"),"outsider minute read")
print("MINUTE_NATIVE_PASS")

# Actual existing task Storage + task_attachments API flow.
filename="asvs-fixture.txt"
task_path=f"{owner}/{task}/{uuid.uuid4()}-{filename}"
direct="/storage/v1/object/task-attachments/"+urllib.parse.quote(task_path,safe="/")
headers={"Content-Type":"text/plain","x-upsert":"false"}
denied(req("POST",direct,None,payload,headers),"anonymous task write")
ok(req("POST",direct,"owner",payload,headers),"authorized task upload")
row=dict(task_id=task,file_name=filename,file_path=task_path,file_size=len(payload),mime_type="text/plain",uploaded_by=owner)
response=json.loads(ok(req("POST","/rest/v1/task_attachments","owner",row,{"Prefer":"return=representation"}),"authorized task row"))
assert len(response)==1
task_attachment=checked_uuid(response[0]["id"])
assert ok(obj("task-attachments",task_path,"owner"),"authenticated task bytes")==payload
denied(obj("task-attachments",task_path,None),"anonymous task read")
denied(obj("task-attachments",task_path,"outsider"),"outsider task read")
foreign=req("GET","/rest/v1/task_attachments?select=id&id=eq."+task_attachment,"outsider")
assert foreign[0] in (401,403,404) or (foreign[0]==200 and json.loads(foreign[1])==[])
print("TASK_NATIVE_PASS")
if FIXTURE.get("enforce_cutover",False):
    # Authenticated users must also be denied issuance of old public URL capabilities.
    for bucket,p in (("minutes-attachments",path),("task-attachments",task_path)):
        q=urllib.parse.quote(p,safe="/")
        for route in ("/storage/v1/object/sign/"+bucket+"/"+q,
                      "/storage/v1/object/sign/"+bucket,
                      "/storage/v1/object/upload/sign/"+bucket+"/"+q):
            args={"expiresIn":300,"paths":[p]}
            status,_=req("POST",route,"owner",args)
            assert status in (403,404), f"old signed capability route: HTTP {status}"
    print("LEGACY_URL_CUTOVER_PASS")
# Disposable fixture is destroyed by the fixture owner after test; no user or
# persistent production cleanup is attempted.
