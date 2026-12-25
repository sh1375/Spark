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
for k in ("owner_token","outsider_token","anon_key","service_token"):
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
payload=b"Spark synthetic business attachment\n"
mode=FIXTURE["business_mode"]
assert mode in ("business-unavailable","business-clean")
def task_upload(actor, content, filename="fixture.txt", mime="text/plain"):
    q=urllib.parse.urlencode({"task":task,"size":len(content)})
    return req("POST","/functions/v1/task-attachment-upload?"+q,actor,content,{
       "Content-Type":mime,"X-Spark-File-Name":urllib.parse.quote(filename,safe="")})
def inventory():
    tm=json.loads(ok(req("GET","/rest/v1/task_attachments?select=id&task_id=eq."+task,"service"),"task fixture metadata"))
    mm=json.loads(ok(req("GET","/rest/v1/minutes_attachments?select=id&minute_id=eq."+minute,"service"),"minute fixture metadata"))
    obj1=json.loads(ok(req("POST","/storage/v1/object/list/task-attachments","service",{"prefix":owner+"/"+task,"limit":100,"offset":0}),"task fixture objects"))
    obj2=json.loads(ok(req("POST","/storage/v1/object/list/minutes-attachments","service",{"prefix":"","limit":100,"offset":0}),"minute fixture objects"))
    return tm,mm,obj1,obj2
assert inventory()==([],[],[],[])
path=owner+"/"+task+"/"+str(uuid.uuid4())+".txt"
direct="/storage/v1/object/task-attachments/"+urllib.parse.quote(path,safe="/")
headers={"Content-Type":"text/plain","x-upsert":"false"}
denied(req("POST",direct,"owner",payload,headers),"direct task owner POST")
denied(req("PUT",direct,"owner",payload,headers),"direct task owner PUT")
denied(req("POST","/rest/v1/task_attachments","owner",{"task_id":task,"file_name":"fixture.txt","file_path":path,"file_size":len(payload),"mime_type":"text/plain","uploaded_by":owner}),"forged metadata without scanner-created object")
denied(task_upload("outsider",payload),"outsider task Edge")
denied(task_upload(None,payload),"anonymous task Edge")
assert task_upload("owner",b"not a pdf","fixture.pdf","application/pdf")[0]==415
assert minute_upload("owner",b"\x00fixture-not-text")[0]==415
assert inventory()==([],[],[],[])
print("BUSINESS_DIRECT_AND_FORMAT_DENIAL_PASS")
if mode=="business-unavailable":
    for label,result in (("task",task_upload("owner",payload)),("minutes",minute_upload("owner",payload))):
        assert result[0]==503 and json.loads(result[1]).get("error")=="SCANNER",f"{label} scanner outage not explicit"
    assert inventory()==([],[],[],[])
    print("BUSINESS_SCANNER_UNAVAILABLE_FAIL_CLOSED_PASS (real scan not tested)")
else:
    # Actual scanner/TLS provider must be installed in this disposable fixture.
    task_result=json.loads(ok(task_upload("owner",payload),"scanner-approved task"))
    ta=checked_uuid(task_result["attachment_id"])
    tr=json.loads(ok(req("GET","/rest/v1/task_attachments?select=file_path,file_size,mime_type&id=eq."+ta,"owner"),"owner metadata"))[0]
    assert tr["file_size"]==len(payload) and tr["mime_type"]=="text/plain"
    assert ok(obj("task-attachments",tr["file_path"],"owner"),"owner task bytes")==payload
    denied(obj("task-attachments",tr["file_path"],"outsider"),"outsider task bytes")
    # PostgREST UPDATE blocked can return 204 no affected rows; verify state, not status alone.
    req("PATCH","/rest/v1/task_attachments?id=eq."+ta,"owner",{"file_name":"renamed.exe"})
    check=json.loads(ok(req("GET","/rest/v1/task_attachments?select=file_name&id=eq."+ta,"owner"),"immutable metadata"))
    assert check[0]["file_name"]=="fixture.txt"
    wrong=dict(task_id=task,file_name="fixture.exe",file_path=tr["file_path"],file_size=len(payload),mime_type="text/plain",uploaded_by=owner)
    denied(req("POST","/rest/v1/task_attachments","owner",wrong),"relabel via duplicate insert")
    minute_result=json.loads(ok(minute_upload("owner",payload),"scanner-approved minutes"))
    ma=checked_uuid(minute_result["attachment_id"])
    ok(rpc("finalize_minutes_attachment","owner",{"p_attachment_id":ma}),"finalize minutes")
    mp=json.loads(ok(rpc("get_minutes_attachment_signed_url","owner",{"p_attachment_id":ma}),"minutes owner path"))
    assert ok(obj("minutes-attachments",mp,"owner"),"owner minutes bytes")==payload
    denied(obj("minutes-attachments",mp,"outsider"),"outsider minutes bytes")
    ok(req("DELETE","/storage/v1/object/task-attachments","owner",{"prefixes":[tr["file_path"]]}),"owner delete scanned task bytes")
    ok(req("DELETE","/rest/v1/task_attachments?id=eq."+ta,"owner"),"owner delete task metadata")
    denied(obj("task-attachments",tr["file_path"],"service"),"task object removed")
    print("BUSINESS_ACTUAL_SCANNER_OWNER_TRANSFER_PASS")
