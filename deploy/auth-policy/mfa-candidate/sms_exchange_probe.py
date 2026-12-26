"""SMS proof exchange native endpoint acceptance, disposable app-schema fixture only.
Requires exact native candidate, staged generation/SMS SQL, and test-only seed RPC.
Hardcoded internal Docker host names prevent accidental production requests.
"""
import base64,concurrent.futures,hashlib,hmac,json,os,time,urllib.request,urllib.error
SERVICE=os.environ["TEST_SERVICE"]
GRANT_ONLY=os.environ.get("TEST_SMS_GRANT_ONLY")=="1"
ALLOW_LEVEL="GRANTED" if GRANT_ONLY else "FULL"
DENY_LEVEL="NOT_GRANTED" if GRANT_ONLY else "BLOCKED"
def req(host,path,token=None,data=None,method=None):
    hd={"Content-Type":"application/json"}
    if token:hd["Authorization"]="Bearer "+token
    r=urllib.request.Request("http://"+host+path,None if data is None else json.dumps(data).encode(),hd,method=method)
    try:
        with urllib.request.urlopen(r,timeout=10) as response:
            b=response.read()
            return response.status,json.loads(b) if b else {}
    except urllib.error.HTTPError as error:return error.code,{}
def auth(path,token=None,data=None,method=None):return req("api:9999",path,token,data,method)
def rest(path,token=None,data=None,method=None):return req("rest:3000",path,token,data,method)
def claims(token):
    p=token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(p+"="*((4-len(p)%4)%4)))
def generation(token):return claims(token).get("spark_auth_generation",0)
def signup(tag):
    data={"email":"spark-sms-exchange-fixture-"+tag+"@example.invalid","password":"unique-sms-exchange-fixture-258"}
    status,_=auth("/signup",data=data);assert status==200,("signup",status)
    status,result=auth("/token?grant_type=password",data=data);assert status==200,("login",status)
    assert generation(result["access_token"])==0,"initial generation unexpected"
    return result
def seed(session,expired=False,enrollment=False):
    c=claims(session["access_token"]);raw=os.urandom(32)
    status,d=rest("/rpc/spark_test_seed_sms_exchange_fixture",SERVICE,{"p_user_id":c["sub"],"p_session_id":c["session_id"],"p_proof_hash":hashlib.sha256(raw).hexdigest(),"p_expired":expired,"p_enrollment":enrollment,"p_generation":generation(session["access_token"])})
    assert status==200 and d.get("ok"),("synthetic challenge/proof seed failed",status)
    return raw.hex()
def exchange(session,proof):return auth("/spark/sms-mfa-exchange",session["access_token"],{"proof":proof})
def canonical(token):
    if GRANT_ONLY:
        c=claims(token)
        status,result=rest("/rpc/has_active_login_sms_mfa_grant",token,{"p_user_id":c["sub"],"p_session_id":c["session_id"]})
        return status,"GRANTED" if result is True else ("NOT_GRANTED" if result is False else "INVALID")
    status,result=rest("/rpc/spark_realtime_authorize_v1",token,{})
    return status,result.get("access_level")
def deny(status,label):assert 400<=status<500,(label,status)
def old_denied(old):
    deny(auth("/user",old["access_token"])[0],"old native access")
    deny(canonical(old["access_token"])[0],"old REST generation")
    deny(auth("/token?grant_type=refresh_token",data={"refresh_token":old["refresh_token"]})[0],"old native refresh")
def positive_new(old,issued,expected_aal="aal1"):
    assert issued.get("access_token") and issued.get("refresh_token"),"new native credentials missing"
    assert issued["access_token"]!=old["access_token"] and issued["refresh_token"]!=old["refresh_token"]
    assert generation(issued["access_token"])==generation(old["access_token"])+1 and claims(issued["access_token"]).get("aal")==expected_aal,"native SMS generation/assurance mismatch"
    assert claims(issued["access_token"])["session_id"]==claims(old["access_token"])["session_id"],"unexpected native sid replacement"
    assert auth("/user",issued["access_token"])[0]==200,"new native access denied"
    assert canonical(issued["access_token"])==(200,ALLOW_LEVEL),"new generation authorization denied"

a=signup("one");b=signup("peer-expired");c=signup("concurrent")
proof=seed(a)
expired=seed(b,True)
assert auth("/user",a["access_token"])[0]==200 and canonical(a["access_token"])==(200,DENY_LEVEL),"OTP consume alone authorized or removed restricted session"
deny(exchange(a,"0"*64)[0],"wrong proof")
deny(exchange(b,proof)[0],"foreign proof")
assert canonical(a["access_token"])==(200,DENY_LEVEL),"failed exchange changed canonical access"
status,issued=exchange(a,proof);assert status==200,("legitimate exchange",status)
positive_new(a,issued);old_denied(a)
deny(exchange(issued,proof)[0],"consumed proof replay")
status,renewed=auth("/token?grant_type=refresh_token",data={"refresh_token":issued["refresh_token"]})
assert status==200 and generation(renewed["access_token"])==1 and canonical(renewed["access_token"])==(200,ALLOW_LEVEL),"legitimate refresh lost generation grant"
print("SMS_MFA_NATIVE_PROOF_REPLAY_BARRIER_PASS")

deny(exchange(b,expired)[0],"expired proof")
assert auth("/user",b["access_token"])[0]==200 and canonical(b["access_token"])==(200,DENY_LEVEL),"expired proof changed account"
proof2=seed(c)
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
    results=list(pool.map(lambda _:exchange(c,proof2),range(2)))
success=[item for status,item in results if status==200]
failed=[status for status,_ in results if status!=200]
assert len(success)==1 and len(failed)==1 and 400<=failed[0]<500,("concurrent proof outcomes",[status for status,_ in results])
positive_new(c,success[0]);old_denied(c)
assert canonical(renewed["access_token"])==(200,ALLOW_LEVEL),"unrelated session affected"
print("SMS_MFA_NATIVE_CONCURRENT_PROOF_PASS")
print("SMS_MFA_NATIVE_EXCHANGE_GRANT_PREDICATE_PASS" if GRANT_ONLY else "SMS_MFA_NATIVE_EXCHANGE_CANDIDATE_PASS")

# Test actual unchanged enrollment OTP path: new pending factor becomes active,
# but old pre-enrollment generation stays restricted until native exchange.
enrolled_old=signup("enrollment")
enrolled_proof=seed(enrolled_old,enrollment=True)
assert canonical(enrolled_old["access_token"])==(200,DENY_LEVEL),"enrollment OTP alone upgraded old access"
status,enrolled_new=exchange(enrolled_old,enrolled_proof)
assert status==200,("enrollment exchange",status)
positive_new(enrolled_old,enrolled_new);old_denied(enrolled_old)
deny(exchange(enrolled_new,enrolled_proof)[0],"enrollment proof replay")
print("SMS_MFA_NATIVE_ENROLLMENT_EXCHANGE_PASS")

if not GRANT_ONLY:
    # Begin actual switch from currently authorized SMS to TOTP.
    status, intent=rest("/rpc/begin_mfa_method_switch",renewed["access_token"],{"p_to_method":"totp"})
    assert status==200 and intent.get("ok") and intent.get("requires_current_factor_proof"),("actual begin switch",status,intent.get("error"))
    intent_id=intent["intent_id"]
    status, before=rest("/rpc/confirm_mfa_method_switch_current",renewed["access_token"],{"p_intent_id":intent_id})
    assert status==200 and before.get("error")=="CURRENT_FACTOR_PROOF_REQUIRED",("stale MFA proof accepted",status,before.get("error"))
    stepup=seed(renewed)
    status, before=rest("/rpc/confirm_mfa_method_switch_current",renewed["access_token"],{"p_intent_id":intent_id})
    assert status==200 and before.get("error")=="CURRENT_FACTOR_PROOF_REQUIRED",("unexchanged OTP proof accepted",status,before.get("error"))
    status, stepped=exchange(renewed,stepup)
    assert status==200,("fresh SMS switch proof exchange",status)
    positive_new(renewed,stepped);old_denied(renewed)
    status, confirmed=rest("/rpc/confirm_mfa_method_switch_current",stepped["access_token"],{"p_intent_id":intent_id})
    assert status==200 and confirmed.get("ok") and confirmed.get("current_method_verified_at"),("actual switch current confirmation",status,confirmed.get("error"))
    print("SMS_MFA_NATIVE_SWITCH_CURRENT_PROOF_PASS")
