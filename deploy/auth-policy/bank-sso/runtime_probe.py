"""Real native Auth + mock bank OIDC runtime, disposable synthetic identities only."""
import base64, hashlib, hmac, struct, json, os, secrets, ssl, time, urllib.error, urllib.parse, urllib.request
ORIGIN="https://spark.invalid"; AUTH="https://api:9999"; API=AUTH+"/spark/bank-sso"
admin_key=os.environ["TEST_BANK_ADMIN_KEY"]; secret=os.environ["TEST_BANK_CLIENT_SECRET"]; fixture=json.load(open("/fixture/bank-user.json"));actor=fixture["id"]
ctx=ssl.create_default_context(cafile="/fixture/ca.crt")
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None
opener=urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx),NoRedirect())
def req(url,body=None,cookie=None,key=None,token=None):
    headers={"Origin":ORIGIN,"Content-Type":"application/json"}
    if cookie:headers["Cookie"]=cookie
    if key:headers["X-Spark-Bank-SSO-Admin-Key"]=key
    if token:headers["Authorization"]="Bearer "+token
    r=urllib.request.Request(url,headers=headers,data=None if body is None else json.dumps(body).encode())
    try:response=opener.open(r,timeout=25)
    except urllib.error.HTTPError as ex:response=ex
    with response:
        raw=response.read(262144)
        try:data=json.loads(raw)
        except Exception:data={}
        return response.status,data,response.headers
def admin(action,**kwargs):return req(API+"/admin",{"action":action,"actor":actor,**kwargs},key=admin_key)
def assert_status(result,n):
    assert result[0]==n, f"unexpected status {result[0]} expected {n}"
    return result[1]
def b64(v):return base64.urlsafe_b64encode(v).rstrip(b"=").decode()
def start():
    verifier=secrets.token_urlsafe(32);challenge=b64(hashlib.sha256(verifier.encode()).digest())
    status,data,headers=req(API+"/start",{"challenge":challenge});assert status==200
    cookie=headers["Set-Cookie"].split(";",1)[0];assert cookie.startswith("__Host-spark-bank-sso=")
    assert "Secure" in headers["Set-Cookie"] and "HttpOnly" in headers["Set-Cookie"] and "SameSite=Lax" in headers["Set-Cookie"]
    ir=req(data["url"]);assert ir[0]==303
    callback=urllib.parse.urlsplit(ir[2]["Location"]);assert callback.netloc=="spark.invalid"
    return verifier,cookie,API+"/callback?"+callback.query
def callback(verifier,cookie,url):
    status,_,headers=req(url,cookie=cookie)
    if status!=303:return status,None
    location=urllib.parse.urlsplit(headers["Location"])
    assert location.netloc=="spark.invalid" and location.path=="/auth/sso-callback" and not location.query
    code=urllib.parse.parse_qs(location.fragment)["code"][0]
    return status,code
assert assert_status(req(API+"/status"),200)["enabled"] is False
assert_status(req(API+"/admin",{"action":"status","actor":actor},key="incorrect"),403)
empty=assert_status(admin("status"),200);assert empty["ready"] and not empty["configured"] and not empty["enabled"] and not empty["issuer"]
issuer="https://idp.spark.test:9443";client_id="spark-fixture"
for unsafe in ("http://idp.spark.test:9443","https://127.0.0.1:9443","https://169.254.169.254","https://localhost","https://spark.invalid"):
    assert_status(admin("test",issuer=unsafe,client_id=client_id),403)
assert_status(admin("test",issuer=issuer,client_id=client_id),200)
assert_status(admin("save",issuer=issuer,client_id=client_id,secret=secret,identity_mode="subject",claim_name="sub",identity_scope="",claim_authoritative=True),200)
saved=assert_status(admin("status"),200);assert saved["configured"] and not saved["enabled"] and saved["issuer"]==issuer and saved["client_id"]==client_id and secret not in json.dumps(saved)
assert_status(admin("enable",issuer=issuer,client_id=client_id,secret="",identity_mode="subject",claim_name="sub",identity_scope="",claim_authoritative=True),200)
status=assert_status(admin("status"),200);assert status["enabled"] and status["configured"] and "secret" not in status and secret not in json.dumps(status)
assert_status(admin("save",issuer=issuer,client_id=client_id,secret="",identity_mode="subject",claim_name="sub",identity_scope="",claim_authoritative=True),403)
v,c,u=start();assert callback(v,c,u)[0]==403 # Unknown subject must not create/link any account.
assert_status(admin("link",subject="bank-fixture-employee",user_id=actor,identity_mode="subject"),200)
v,c,u=start();assert req(u,cookie="__Host-spark-bank-sso="+secrets.token_urlsafe(32))[0]==403
status,code=callback(v,c,u);assert status==303
assert req(u,cookie=c)[0]==403 # single callback
assert_status(req(API+"/exchange",{"code":code,"verifier":secrets.token_urlsafe(32)},cookie=c),403)
session=assert_status(req(API+"/exchange",{"code":code,"verifier":v},cookie=c),200)
assert session["user"]["id"]==actor and isinstance(session["access_token"],str) and isinstance(session["refresh_token"],str)
assert "synthetic-bank-token" not in json.dumps(session) and "synthetic-bank-refresh" not in json.dumps(session)
def claims(token):
    value=token.split(".")[1];return json.loads(base64.urlsafe_b64decode(value+"="*(-len(value)%4)))
old=session["access_token"];old_claims=claims(old);assert old_claims["aal"]=="aal1"
fid=fixture["factor_id"];challenge=assert_status(req(AUTH+"/factors/"+fid+"/challenge",{},token=old),200)
if int(time.time())//30==fixture['step']:time.sleep(31-time.time()%30)
if time.time()%30>25:time.sleep(6)
key=base64.b32decode(fixture["totp"].upper()+"="*((8-len(fixture["totp"])%8)%8));digest=hmac.new(key,struct.pack(">Q",int(time.time())//30),hashlib.sha1).digest();off=digest[-1]&15
pin=str((struct.unpack(">I",digest[off:off+4])[0]&0x7fffffff)%1000000).zfill(6)
upgraded=assert_status(req(AUTH+"/factors/"+fid+"/verify",{"challenge_id":challenge["id"],"code":pin},token=old),200);new_claims=claims(upgraded["access_token"]);assert new_claims["aal"]=="aal2" and new_claims["session_id"]==old_claims["session_id"]
with open("/tmp/sso-claims.json","w") as out:json.dump({"before":old_claims,"after":new_claims},out)
# A distinct session for replay, to preserve the first session for SQL gate validation.
v,c,u=start();status,code=callback(v,c,u);assert status==303
session=assert_status(req(API+"/exchange",{"code":code,"verifier":v},cookie=c),200)
assert_status(req(API+"/exchange",{"code":code,"verifier":v},cookie=c),403)
# Replay must have revoked the native session's refresh token.
ref=session["refresh_token"]
assert req(AUTH+"/token?grant_type=refresh_token",{"refresh_token":ref})[0] in (400,401,403)
# Disabled provider rejects pending grants and the public start button.
v,c,u=start();assert_status(admin("disable"),200)
assert callback(v,c,u)[0]==403
assert assert_status(req(API+"/status"),200)["enabled"] is False
assert_status(admin("unlink",user_id=actor,identity_mode="subject"),200)
assert_status(admin("enable",secret="",identity_mode="personnel",claim_name="employee_id",identity_scope="profile",claim_authoritative=False),403)
assert_status(admin("enable",secret="",identity_mode="personnel",claim_name="employee_id",identity_scope="profile",claim_authoritative=True),200)
v,c,u=start();assert callback(v,c,u)[0]==403
assert_status(admin("link",subject="001234",user_id=actor,identity_mode="personnel"),200)
v,c,u=start();status,code=callback(v,c,u);assert status==303
assert assert_status(req(API+"/exchange",{"code":code,"verifier":v},cookie=c),200)["user"]["id"]==actor
assert_status(admin("disable"),200)
print("BANK_SSO_NATIVE_RUNTIME_PASS: disabled default; unknown subject denied; mapped login; cookie/PKCE/replay; no external tokens; disable")
