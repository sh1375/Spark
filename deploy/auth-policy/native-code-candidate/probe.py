"""Run ONLY inside a disposable internal Docker network against service api:9999."""
import base64, concurrent.futures, hashlib, json, os, secrets, time
import urllib.error, urllib.request

KEY=os.environ["TEST_NATIVE_PASSWORD_CODE_KEY"]
CLIENT="spark-test-browser"
REDIRECT="https://spark.invalid/auth/callback"
HOST="http://api:9999"
def req(path,body=None,key=None,token=None):
    h={"Content-Type":"application/json"}
    if key is not None:h["X-Spark-Native-Code-Key"]=key
    if token is not None:h["Authorization"]="Bearer "+token
    q=urllib.request.Request(HOST+path, None if body is None else json.dumps(body).encode(),h)
    try:
        with urllib.request.urlopen(q,timeout=10) as r:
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
account={"email":"native-code-"+secrets.token_hex(8)+"@example.invalid","password":"fixture-only-long-"+secrets.token_hex(16)}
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
