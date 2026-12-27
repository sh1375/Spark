"""Real native Auth + mock bank OIDC runtime, disposable synthetic identities only."""
import base64, hashlib, json, os, secrets, ssl, time, urllib.error, urllib.parse, urllib.request
ORIGIN="https://spark.invalid"; AUTH="https://api:9999"; API=AUTH+"/spark/bank-sso"
admin_key=os.environ["TEST_BANK_ADMIN_KEY"]; secret=os.environ["TEST_BANK_CLIENT_SECRET"]; actor=os.environ["TEST_BANK_ACTOR"]
ctx=ssl.create_default_context(cafile="/fixture/ca.crt")
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*args,**kwargs):return None
opener=urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx),NoRedirect())
def req(url,body=None,cookie=None,key=None):
    headers={"Origin":ORIGIN,"Content-Type":"application/json"}
    if cookie:headers["Cookie"]=cookie
    if key:headers["X-Spark-Bank-SSO-Admin-Key"]=key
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
assert_status(admin("enable",secret=secret),200)
status=assert_status(admin("status"),200);assert status["enabled"] and status["configured"] and "secret" not in status and secret not in json.dumps(status)
v,c,u=start();assert callback(v,c,u)[0]==403 # Unknown subject must not create/link any account.
assert_status(admin("link",subject="bank-fixture-employee",user_id=actor),200)
v,c,u=start();assert req(u,cookie="__Host-spark-bank-sso="+secrets.token_urlsafe(32))[0]==403
status,code=callback(v,c,u);assert status==303
assert req(u,cookie=c)[0]==403 # single callback
assert_status(req(API+"/exchange",{"code":code,"verifier":secrets.token_urlsafe(32)},cookie=c),403)
session=assert_status(req(API+"/exchange",{"code":code,"verifier":v},cookie=c),200)
assert session["user"]["id"]==actor and isinstance(session["access_token"],str) and isinstance(session["refresh_token"],str)
assert "synthetic-bank-token" not in json.dumps(session) and "synthetic-bank-refresh" not in json.dumps(session)
assert_status(req(API+"/exchange",{"code":code,"verifier":v},cookie=c),403)
# Replay must have revoked the native session's refresh token.
ref=session["refresh_token"]
assert req(AUTH+"/token?grant_type=refresh_token",{"refresh_token":ref})[0] in (400,401,403)
# Disabled provider rejects pending grants and the public start button.
v,c,u=start();assert_status(admin("disable"),200)
assert callback(v,c,u)[0]==403
assert assert_status(req(API+"/status"),200)["enabled"] is False
assert_status(admin("unlink",user_id=actor),200)
print("BANK_SSO_NATIVE_RUNTIME_PASS: disabled default; unknown subject denied; mapped login; cookie/PKCE/replay; no external tokens; disable")
