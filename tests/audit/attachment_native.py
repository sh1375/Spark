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
payload=(b"Spark native attachment acceptance\n"+secrets.token_hex(24).encode()+b"\n") * 16000
# Real >1 MiB request detects the historical Nginx body cap.
assert 1024*1024 < len(payload) < 20*1024*1024
small=b"synthetic authorization probe\n"
denied(minute_upload(None,small),"anonymous minute write")
denied(minute_upload("outsider",small),"outsider minute write")
denied(minute_upload("owner",small,claimed=len(small)+1),"wrong size minute write")
# Runtime early-rejection transport errors (503) are not an authorization PASS.
# Prove independently that no pending metadata or objects are created.
def minute_inventory():
    rows=json.loads(ok(req("GET","/rest/v1/minutes_attachments?select=id,upload_status&minute_id=eq."+minute,"service"),"fixture minute metadata"))
    objects=json.loads(ok(req("POST","/storage/v1/object/list/minutes-attachments","service",{"prefix":"","limit":100,"offset":0}),"fixture minute Storage listing"))
    return rows,objects
assert minute_inventory()==([],[]), "unauthorized small request created fixture metadata/object"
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
denied(req("POST",direct,None,small,headers),"anonymous task write")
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
# Optional policy-specific evidence, detected from actual native bucket metadata.
# No source rows are inspected; fixture owner/service and synthetic paths only.
def bucket_settings(name):
    return json.loads(ok(req("GET","/storage/v1/bucket/"+name,"service"),"fixture bucket metadata"))
mb=bucket_settings("minutes-attachments")
tb=bucket_settings("task-attachments")
if mb.get("file_size_limit")==20*1024*1024 and tb.get("file_size_limit")==50*1024*1024:
    assert "text/plain" in mb["allowed_mime_types"] and "application/pdf" in mb["allowed_mime_types"]
    assert "text/plain" in tb["allowed_mime_types"] and "application/pdf" in tb["allowed_mime_types"]
    assert "application/octet-stream" not in mb["allowed_mime_types"]+tb["allowed_mime_types"]
    task_bad=f"{owner}/{task}/{uuid.uuid4()}-unsupported.bin"
    task_bad_path="/storage/v1/object/task-attachments/"+urllib.parse.quote(task_bad,safe="/")
    denied(req("POST",task_bad_path,"owner",b"synthetic type rejection",{"Content-Type":"application/octet-stream","x-upsert":"false"}),"task disallowed declared MIME")
    denied(obj("task-attachments",task_bad,"service"),"no object from rejected task upload")
    task_large=f"{owner}/{task}/{uuid.uuid4()}-oversize.txt"
    task_large_path="/storage/v1/object/task-attachments/"+urllib.parse.quote(task_large,safe="/")
    denied(req("POST",task_large_path,"owner",b"x"*(50*1024*1024+1),headers),"task upload size limit")
    denied(obj("task-attachments",task_large,"service"),"no object from oversized task upload")
    # Service-role transport still goes through native storage limits. This proves
    # bucket-level limit independent of minute Edge body validation.
    minute_large=f"fixture-size-{uuid.uuid4()}.txt"
    minute_large_path="/storage/v1/object/minutes-attachments/"+minute_large
    denied(req("POST",minute_large_path,"service",b"x"*(20*1024*1024+1),headers),"minutes Storage size limit")
    denied(obj("minutes-attachments",minute_large,"service"),"no object from oversized minute upload")
    # Deliberately benign non-text bytes demonstrate a remaining direct content
    # admission gap rather than claim that declared MIME detects content.
    task_mismatch=f"{owner}/{task}/{uuid.uuid4()}-mismatch.txt"
    task_mismatch_path="/storage/v1/object/task-attachments/"+urllib.parse.quote(task_mismatch,safe="/")
    fake=b"\x00fixture-not-text"
    mismatch=req("POST",task_mismatch_path,"owner",fake,headers)
    if 200<=mismatch[0]<300:
        assert ok(obj("task-attachments",task_mismatch,"service"),"direct task content mismatch diagnostic")==fake
        ok(req("DELETE","/storage/v1/object/task-attachments","service",{"prefixes":[task_mismatch]}),"fixture mismatch cleanup")
        print("TASK_DIRECT_MIME_CONTENT_GAP_CONFIRMED (not content PASS)")
    else:
        denied(mismatch,"direct task content mismatch result")
        print("TASK_DIRECT_MIME_CONTENT_REJECTED (investigate actual cause)")
    # Owner must not bypass the minute Edge content check by directly writing a
    # storage path obtained from the existing authorized begin RPC.
    mismatch_minute=minute_upload("owner",b"\x00fixture-not-text")
    assert mismatch_minute[0]==415,"minute Edge did not reject benign type mismatch"
    # Check that existing authorized object stays byte-identical after attempting
    # direct overwrite. There is deliberately no user UPDATE policy.
    minute_direct="/storage/v1/object/minutes-attachments/"+urllib.parse.quote(path,safe="/")
    denied(req("PUT",minute_direct,"owner",b"synthetic overwrite",{"Content-Type":"text/plain","x-upsert":"true"}),"minute direct overwrite")
    assert ok(obj("minutes-attachments",path,"owner"),"minute object unchanged")==payload
    print("ATTACHMENT_BUCKET_LIMITS_NATIVE_PASS")
else:
    print("ATTACHMENT_BUCKET_LIMITS_NOT_CONFIGURED (not policy PASS)")
# Run the potentially aborting large unauthorized transport diagnostic only
# after the real authenticated byte transfer tests; do not mask their result.
before_rows,before_objects=minute_inventory()
assert len(before_rows)==1 and before_rows[0]["id"]==attachment
large_denial=minute_upload(None,payload)
assert large_denial[0] in (401,403,503),f"large anonymous minute write HTTP {large_denial[0]}"
after_rows,after_objects=minute_inventory()
assert after_rows==before_rows and after_objects==before_objects, "large unauthorized request changed fixture inventory"
if large_denial[0]==503:
    print("LARGE_ANONYMOUS_MINUTE_TRANSPORT_503_NO_WRITES (diagnostic, not auth PASS)")
else:
    print("LARGE_ANONYMOUS_MINUTE_DENIED_NO_WRITES")
if mb.get("file_size_limit")==20*1024*1024 and tb.get("file_size_limit")==50*1024*1024:
    pending=json.loads(ok(rpc("begin_minutes_attachment_upload","owner",{
        "p_minute_id":minute,"p_agenda_result_id":None,"p_decision_id":None,
        "p_original_filename":"fixture-direct-probe.txt","p_mime_type":"text/plain",
        "p_size_bytes":len(small),"p_description":None,"p_attachment_kind":"general","p_revision_number":None
    }),"minute pending path fixture"))
    checked_uuid(pending["attachment_id"])
    pending_path=pending["storage_path"]
    direct_pending="/storage/v1/object/minutes-attachments/"+urllib.parse.quote(pending_path,safe="/")
    denied(req("POST",direct_pending,"owner",small,headers),"minute direct pending path")
    denied(obj("minutes-attachments",pending_path,"service"),"no object from direct minute write")
    print("MINUTE_DIRECT_STORAGE_WRITE_DENIED")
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
