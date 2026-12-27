"""End-to-end acceptance against a disposable two-origin Spark fixture only.
No requests to real sites. Browser TLS trust must be configured normally.
Inputs are synthetic fixture username/password and CA. Never print tokens,
credential values, code, verifier, URL fragment, network bodies or trace.
"""
import base64, hashlib, json, os, re, secrets, ssl, urllib.error, urllib.request
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

app=os.environ["SPARK_TEST_APP_ORIGIN"]
auth=os.environ["SPARK_TEST_AUTH_ORIGIN"]
client=os.environ["SPARK_TEST_NATIVE_CLIENT"]
email=os.environ["SPARK_TEST_EMAIL"]
password=os.environ["SPARK_TEST_PASSWORD"]
anon=os.environ["SPARK_TEST_ANON_KEY"]
ca=os.environ["SPARK_TEST_CA"]
callback=app+"/auth/callback"
def check(name,condition):
    print(name+": "+("PASS" if condition else "FAIL"),flush=True)
    if not condition:raise SystemExit(1)
def valid_origin(origin,host):
    p=urlsplit(origin)
    return p.scheme=="https" and p.hostname==host and p.port is not None and not(p.path or p.query or p.fragment or p.username or p.password)
check("fixture-only origins",valid_origin(app,"spark-app.localhost") and valid_origin(auth,"spark-auth.localhost") and app!=auth)
check("fixture-only identity",email.endswith("@example.invalid") and len(password)>=16)
ctx=ssl.create_default_context(cafile=ca)
class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self,*a,**kw):return None
http=urllib.request.build_opener(urllib.request.HTTPSHandler(context=ctx),NoRedirect())
def request(origin,path,body=None,token=None,source=None):
    hd={"apikey":anon,"Content-Type":"application/json"}
    if source:hd["Origin"]=source
    if token:hd["Authorization"]="Bearer "+token
    q=urllib.request.Request(origin+path,None if body is None else json.dumps(body).encode(),hd)
    try:
        with http.open(q,timeout=15) as r:
            raw=r.read()
            return r.status,json.loads(raw) if raw else {},dict(r.headers)
    except urllib.error.HTTPError as e:return e.code,{},dict(e.headers)
def b64(b):return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
def denied(status):return 400<=status<500
endpoint="/functions/v1/password-login"
for origin,route in [(auth,"/auth/v1/user"),(auth,"/rest/v1/"),(auth,"/storage/v1/object"),(auth,"/functions/v1/custom-mfa"),(app,"/auth/v1/spark/native-password/authorize"),(auth,"/auth/v1/spark/native-password/authorize")]:
    check("restricted route "+route,denied(request(origin,route,{})[0]))
check("legacy public password grant denied",denied(request(app,"/auth/v1/token?grant_type=password",{"email":email,"password":password},source=app)[0]))
v=b64(secrets.token_bytes(32));state=b64(secrets.token_bytes(32))
common={"client_id":client,"redirect_uri":callback,"state":state}
begin={**common,"operation":"authorize","method":"email","identifier":email,"password":password,"code_challenge":b64(hashlib.sha256(v.encode()).digest()),"code_challenge_method":"S256"}
check("main-origin password authorize denied",denied(request(app,endpoint,begin,source=app)[0]))
check("unapproved Origin denied",denied(request(auth,endpoint,begin,source="https://unauthorized.invalid")[0]))
check("wrong credential denied",denied(request(auth,endpoint,{**begin,"password":"wrong-fixture-only"},source=auth)[0]))
status,data,_=request(auth,endpoint,begin,source=auth)
check("Edge native authorize returns only code",status==200 and data.get("code") and data.get("state")==state and "access_token" not in data and "refresh_token" not in data)
exchange={**common,"operation":"exchange","code":data["code"],"code_verifier":v}
check("Auth-origin code exchange denied",denied(request(auth,endpoint,exchange,source=auth)[0]))
check("wrong PKCE verifier denied",denied(request(app,endpoint,{**exchange,"code_verifier":b64(secrets.token_bytes(32))},source=app)[0]))
status,data,_=request(app,endpoint,exchange,source=app)
check("actual Edge canonical session exchange",status==200 and data.get("access_token") and data.get("refresh_token"))
access,refresh=data["access_token"],data["refresh_token"]
check("native Auth current user",request(app,"/auth/v1/user",token=access,source=app)[0]==200)
check("wrong verified replay denied",denied(request(app,endpoint,{**exchange,"code_verifier":b64(secrets.token_bytes(32))},source=app)[0]))
check("wrong verifier cannot revoke winning session",request(app,"/auth/v1/user",token=access,source=app)[0]==200)
check("verified replay denied",denied(request(app,endpoint,exchange,source=app)[0]))
check("verified replay revokes access",denied(request(app,"/auth/v1/user",token=access,source=app)[0]))
check("verified replay revokes refresh",denied(request(app,"/auth/v1/token?grant_type=refresh_token",{"refresh_token":refresh},source=app)[0]))
# Real React/SDK/Chromium without route mocking or certificate bypass. Browser
# process must have the fixture CA installed in its isolated trust database.
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    context=browser.new_context()
    page=context.new_page()
    seen={"authorize":0,"exchange":0,"bad":False,"exchange_status":0}
    def inspect_request(r):
        if r.url.startswith((app+"/",auth+"/")) and r.url.endswith(endpoint):
            try: body=r.post_data_json
            except Exception:seen["bad"]=True;return
            op=body.get("operation")
            if op in ("authorize","exchange"):
                seen[op]+=1
                expected=auth if op=="authorize" else app
                if not r.url.startswith(expected+"/"):seen["bad"]=True
                if op=="authorize" and ("code_verifier" in body or "password" not in body):seen["bad"]=True
                if op=="exchange" and ("password" in body or "code_verifier" not in body):seen["bad"]=True
                if "x-spark-native-code-key" in r.headers:seen["bad"]=True
    def inspect_response(r):
        if r.url==app+endpoint and r.request.method=="POST":seen["exchange_status"]=r.status
    page.on("request",inspect_request);page.on("response",inspect_response)
    # First prove forged callback without a pending session fails before exchange.
    page.goto(callback+"#code="+b64(secrets.token_bytes(32))+"&state="+b64(secrets.token_bytes(32)),wait_until="domcontentloaded")
    page.get_by_role("alert").wait_for(timeout=15000)
    check("forged callback state does not send exchange",seen["exchange"]==0 and page.url==callback)
    page.goto(app+"/",wait_until="domcontentloaded")
    trigger=page.get_by_role("button",name="ورود با رمز عبور",exact=True)
    trigger.wait_for(timeout=30000)
    check("app-origin password field absent",page.locator('input[type="password"]').count()==0)
    trigger.click()
    page.wait_for_url(auth+"/login",timeout=30000)
    page.get_by_role("tab",name="ایمیل",exact=True).click()
    page.locator('input[name="username"]').fill(email)
    page.locator('input[name="password"]').fill(password)
    check("Auth-origin fragment scrubbed",page.url==auth+"/login")
    page.locator('button[type="submit"]').click()
    page.wait_for_url(app+"/",timeout=30000)
    check("actual UI authorize and callback exchange once",seen["authorize"]==1 and seen["exchange"]==1 and seen["exchange_status"]==200 and not seen["bad"])
    # Do not export the session. Assert only the state transition and storage
    # shape; actual canonical MFA UI protected-access test remains separate.
    session_shape=page.evaluate("""() => {try {const s=JSON.parse(localStorage.getItem('meeting-manager-auth')||'null');return Boolean(s?.access_token&&s?.refresh_token&&!sessionStorage.getItem('spark-native-password-pkce-v1'))}catch{return false}}""")
    check("actual SDK session and consumed PKCE state",session_shape)
    context.close();browser.close()
print("Real Edge/browser callback probe complete; full protected MFA/Storage/Realtime and deployment acceptance remains separate.")
