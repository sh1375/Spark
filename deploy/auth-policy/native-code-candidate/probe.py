"""Run ONLY inside a disposable internal Docker network against service api:9999."""
import base64, concurrent.futures, hashlib, json, os, secrets, time
import urllib.error, urllib.request, ssl

KEY=os.environ["TEST_NATIVE_PASSWORD_CODE_KEY"]
CLIENT="spark-test-browser"
REDIRECT="https://spark.invalid/auth/callback"
TLS=os.environ.get("TEST_SPARK_AUTH_TLS")=="true"
HOST=("https" if TLS else "http")+"://api:9999"
CONTEXT=ssl.create_default_context(cafile="/fixture/ca.crt") if TLS else None
def req(path,body=None,key=None,token=None):
    h={"Content-Type":"application/json"}
    if key is not None:h["X-Spark-Native-Code-Key"]=key
    if token is not None:h["Authorization"]="Bearer "+token
    q=urllib.request.Request(HOST+path, None if body is None else json.dumps(body).encode(),h)
    try:
        with urllib.request.urlopen(q,timeout=10,context=CONTEXT) as r:
            raw=r.read()
            return r.status,json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:return e.code,{}
def check(label,success):
    print(label+": "+("PASS" if success else "FAIL"),flush=True)
    if not success: raise SystemExit(1)
def denied(x): return 400<=x<500
def b64(x):return base64.urlsafe_b64encode(x).rstrip(b"=").decode()
def claims(token):
    payload=token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(payload+"="*(-len(payload)%4)))
for _ in range(60):
    try:
        if req("/health")[0]==200:break
    except Exception:time.sleep(2)
else:raise SystemExit("fixture not available")
if TLS:
    # HTTPS with a correctly trusted CA is already used by every assertion below.
    # Plain HTTP, a missing CA and a wrong host must not receive application data.
    try:
        with urllib.request.urlopen("http://api:9999/health",timeout=3) as r:
            check("plaintext Auth rejected",r.status>=400)
    except (OSError,urllib.error.URLError): print("plaintext Auth rejected: PASS",flush=True)
    try:
        urllib.request.urlopen(HOST+"/health",timeout=3)
        check("untrusted CA rejected",False)
    except (OSError,urllib.error.URLError): print("untrusted CA rejected: PASS",flush=True)
    check("strict CA validation active",CONTEXT.check_hostname and CONTEXT.verify_mode==ssl.CERT_REQUIRED)
account={"email":"native-code-"+secrets.token_hex(8)+"@example.invalid","password":("ش"*64+secrets.token_hex(16)) if os.environ.get("TEST_SPARK_L2_ARGON2")=="true" else ("fixture-only-long-"+secrets.token_hex(16))}
check("fixture signup",req("/signup",account)[0]==200)
check("legacy password grant disabled",denied(req("/token?grant_type=password",account)[0]))
for grant in ("pkce","id_token","web3","token"):
    check("unused grant "+grant+" denied",denied(req("/token?grant_type="+grant,{})[0]))
check("optional OAuth server denied",denied(req("/.well-known/oauth-authorization-server")[0]))
def request_code():
    verifier=b64(secrets.token_bytes(32));state=b64(secrets.token_bytes(32))
    common={"client_id":CLIENT,"redirect_uri":REDIRECT,"state":state}
    request={**account,**common,"code_challenge":b64(hashlib.sha256(verifier.encode()).digest()),"code_challenge_method":"S256"}
    check("missing key rejected",denied(req("/spark/native-password/authorize",request)[0]))
    check("wrong credentials rejected",denied(req("/spark/native-password/authorize",{**request,"password":"wrong-fixture"},KEY)[0]))
    status,response=req("/spark/native-password/authorize",request,KEY)
    check("authorization returns only code",status==200 and response.get("code") and "access_token" not in response and "refresh_token" not in response and response.get("state")==state)
    return {**common,"code":response["code"],"code_verifier":verifier}
def redeem(p):return req("/spark/native-password/exchange",p,KEY)
p=request_code()
for key,value in [("client_id","wrong"),("redirect_uri",REDIRECT+"/"),("state",b64(secrets.token_bytes(32))),("code_verifier",b64(secrets.token_bytes(32)))]:
    check("invalid "+key+" rejected",denied(redeem({**p,key:value})[0]))
status,result=redeem(p)
check("valid code exchange",status==200 and result.get("access_token") and result.get("refresh_token"))
access,refresh=result["access_token"],result["refresh_token"]
claim=claims(access)
check("native password AMR and session",claim.get("session_id") and any(a.get("method")=="password" for a in claim.get("amr",[])))
check("native user positive",req("/user",token=access)[0]==200)
check("direct others logout rejected",req("/logout?scope=others",{},token=access)[0]==403)
check("denied others logout preserves current session",req("/user",token=access)[0]==200)
# Older SDKs omit scope or use global for normal logout. Each must invalidate
# its own token while preserving another device, never perform remote logout.
for path,expected_status in (("/logout?scope=local",204),("/logout",204),("/logout?scope=global",403)):
    verifier_local=b64(secrets.token_bytes(32));state_local=b64(secrets.token_bytes(32))
    local_common={"client_id":CLIENT,"redirect_uri":REDIRECT,"state":state_local}
    status,local_code=req("/spark/native-password/authorize",{**account,**local_common,"code_challenge":b64(hashlib.sha256(verifier_local.encode()).digest()),"code_challenge_method":"S256"},KEY)
    check("compatible logout fixture authorize",status==200 and local_code.get("code"))
    status,local_session=redeem({**local_common,"code":local_code["code"],"code_verifier":verifier_local})
    check("compatible logout fixture exchange",status==200 and local_session.get("access_token"))
    check("compatible logout response "+path,req(path,{},token=local_session["access_token"])[0]==expected_status)
    check("compatible logout invalidates current access "+path,denied(req("/user",token=local_session["access_token"])[0]))
    check("compatible logout invalidates current refresh "+path,denied(req("/token?grant_type=refresh_token",{"refresh_token":local_session["refresh_token"]})[0]))
    check("compatible logout preserves other session "+path,req("/user",token=access)[0]==200)
check("wrong replay verifier denied",denied(redeem({**p,"code_verifier":b64(secrets.token_bytes(32))})[0]))
check("wrong replay doesn't revoke",req("/user",token=access)[0]==200)
check("verified replay denied",denied(redeem(p)[0]))
check("verified replay revokes access",denied(req("/user",token=access)[0]))
check("verified replay revokes refresh",denied(req("/token?grant_type=refresh_token",{"refresh_token":refresh})[0]))
p=request_code()
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
    outcomes=list(pool.map(lambda _:redeem(p),range(2)))
winners=[r for status,r in outcomes if status==200]
check("concurrent exactly one issuance",len(winners)==1 and sum(denied(status) for status,r in outcomes)==1)
check("concurrent replay revokes winner",denied(req("/user",token=winners[0]["access_token"])[0]))
print("Native backend probe passed; gateway/UI, full MFA and every protected service still require independent tests.")

# Joint candidate test: the native password code must start the same canonical
# generation-0 session, and native TOTP must supersede its access and refresh.
# This intentionally uses a distinct fixture account and no legacy password grant.
if os.environ.get("TEST_COMBINED_NATIVE_MFA") == "true":
    import hmac, struct
    account={"email":"combined-"+secrets.token_hex(8)+"@example.invalid","password":"fixture-only-combined-"+secrets.token_hex(16)}
    check("combined fixture signup",req("/signup",account)[0]==200)
    verifier=b64(secrets.token_bytes(32));state=b64(secrets.token_bytes(32))
    common={"client_id":CLIENT,"redirect_uri":REDIRECT,"state":state}
    request={**account,**common,"code_challenge":b64(hashlib.sha256(verifier.encode()).digest()),"code_challenge_method":"S256"}
    status,response=req("/spark/native-password/authorize",request,KEY)
    check("combined native authorize",status==200 and response.get("code"))
    status,issued=redeem({**common,"code":response["code"],"code_verifier":verifier})
    check("combined native code exchange",status==200 and issued.get("access_token") and issued.get("refresh_token"))
    old=issued["access_token"];old_refresh=issued["refresh_token"]
    check("combined generation zero",claims(old).get("aal")=="aal1" and claims(old).get("spark_auth_generation",0)==0)
    status,factor=req("/factors",{"factor_type":"totp","friendly_name":"combined disposable fixture"},token=old)
    check("combined TOTP enroll",status==200)
    fid=factor["id"]; secret=factor["totp"]["secret"]
    status,challenge=req("/factors/"+fid+"/challenge",{},token=old)
    check("combined TOTP challenge",status==200)
    if time.time()%30>25:time.sleep(6)
    key=base64.b32decode(secret.upper()+"="*((8-len(secret)%8)%8))
    digest=hmac.new(key,struct.pack(">Q",int(time.time())//30),hashlib.sha1).digest()
    off=digest[-1]&15
    totp=str((struct.unpack(">I",digest[off:off+4])[0]&0x7fffffff)%1000000).zfill(6)
    status,mfa=req("/factors/"+fid+"/verify",{"challenge_id":challenge["id"],"code":totp},token=old)
    check("combined native TOTP verify",status==200 and mfa.get("access_token") and mfa.get("refresh_token"))
    upgraded=mfa["access_token"]
    check("combined generation one and native sid retained",claims(upgraded).get("spark_auth_generation")==1 and claims(upgraded).get("aal")=="aal2" and claims(upgraded).get("session_id")==claims(old).get("session_id"))
    check("combined old access denied",denied(req("/user",token=old)[0]))
    check("combined old refresh denied",denied(req("/token?grant_type=refresh_token",{"refresh_token":old_refresh})[0]))
    check("combined replacement access valid",req("/user",token=upgraded)[0]==200)
    status,renewed=req("/token?grant_type=refresh_token",{"refresh_token":mfa["refresh_token"]})
    check("combined replacement refresh valid",status==200 and claims(renewed["access_token"]).get("spark_auth_generation")==1)
    print("Combined native code-to-TOTP generation probe passed; SQL/REST, SMS, app and all protected paths remain separate.")

    if os.environ.get("TEST_SPARK_BANK_SSO")=="true":
        # Synthetic TOTP secret only; transferred privately between disposable fixtures.
        with open('/tmp/spark-bank-fixture.json','w') as f: json.dump({'id':claims(upgraded)['sub'],'factor_id':fid,'totp':secret,'step':int(time.time())//30},f)
