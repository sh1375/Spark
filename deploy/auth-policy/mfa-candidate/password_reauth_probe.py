"""ASVS 7.2.4 current-password reauthentication probe. Disposable native
Auth/REST fixture only: no user records, credentials, or live requests.
"""
import json
import base64
import hashlib
import hmac
import os
import time
import secrets
import urllib.error
import urllib.request

def call(host, path, token=None, data=None, method=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    request = urllib.request.Request(
        "http://" + host + path,
        None if data is None else json.dumps(data).encode(),
        headers, method=method,
    )
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            payload = response.read()
            return response.status, json.loads(payload) if payload else {}
    except urllib.error.HTTPError as error:
        return error.code, {}

def auth(path, token=None, data=None, method=None):
    return call("api:9999", path, token, data, method)

def rest(token):
    return call("rest:3000", "/session_probe?select=id", token)[0]

def denied(status):
    return 400 <= status < 500

def login(email, password):
    status, issued = auth("/token?grant_type=password", data={"email": email, "password": password})
    assert status == 200 and issued.get("access_token") and issued.get("refresh_token"), ("fixture login", status)
    return issued

def signup(email, password):
    status, _ = auth("/signup", data={"email": email, "password": password})
    assert status == 200, ("fixture signup", status)

def password():
    return "spark-synthetic-" + secrets.token_hex(18)

suffix = secrets.token_hex(8)
email = "spark-password-fixture-" + suffix + "@example.invalid"
other_email = "spark-password-peer-" + suffix + "@example.invalid"
original_password, new_password, wrong_password, other_password = [password() for _ in range(4)]
signup(email, original_password)
signup(other_email, other_password)
current = login(email, original_password)
sibling = login(email, original_password)
other = login(other_email, other_password)
assert all(auth("/user", d["access_token"])[0] == 200 and rest(d["access_token"]) == 200
           for d in (current, sibling, other)), "fixture positive control failed"

nonce_mode = os.environ.get("TEST_NONCE_REAUTH") == "true"
if nonce_mode:
    def b64(data): return base64.urlsafe_b64encode(data).rstrip(b"=")
    payload = b64(b'{"alg":"HS256","typ":"JWT"}') + b"." + b64(json.dumps({"role":"service_role","aud":"authenticated","exp":int(time.time())+600}).encode())
    admin = (payload+b"."+b64(hmac.new(os.environ["TEST_JWT_SECRET"].encode(),payload,hashlib.sha256).digest())).decode()
    token_payload = current["access_token"].split(".")[1]
    claims = json.loads(base64.urlsafe_b64decode(token_payload + "=" * (-len(token_payload)%4)))
    nonce = f"{secrets.randbelow(1000000):06d}"
    wrong_nonce = f"{(int(nonce)+1)%1000000:06d}"
    status, seeded = call("rest:3000","/rpc/spark_test_age_password_nonce",admin,
                         {"p_user_id":current["user"]["id"],"p_session_id":claims["session_id"],
                          "p_hash":hashlib.sha224((email+nonce).encode()).hexdigest()},"POST")
    assert status==200 and seeded is True, ("synthetic nonce fixture failed",status)
    missing_status,_ = auth("/user",current["access_token"],{"password":new_password},"PUT")
    assert denied(missing_status),("required nonce missing accepted",missing_status)
    wrong_input={"nonce":wrong_nonce,"password":new_password}
    correct_input={"nonce":nonce,"password":new_password}
else:
    wrong_input={"current_password":wrong_password,"password":new_password}
    correct_input={"current_password":original_password,"password":new_password}

status, _ = auth("/user", current["access_token"], wrong_input, "PUT")
assert denied(status), ("wrong current password accepted", status)
assert auth("/user", current["access_token"])[0] == 200 and rest(current["access_token"]) == 200, "failed reauth revoked valid session"

status, _ = auth("/user", current["access_token"], correct_input, "PUT")
assert status == 200, ("correct password update failed", status)

# Measure old access before testing refresh (refresh could change fixture state).
old_auth = auth("/user", current["access_token"])[0]
old_rest = rest(current["access_token"])
sibling_auth = auth("/user", sibling["access_token"])[0]
sibling_rest = rest(sibling["access_token"])
sibling_refresh = auth("/token?grant_type=refresh_token", data={"refresh_token": sibling["refresh_token"]})[0]
old_refresh = auth("/token?grant_type=refresh_token", data={"refresh_token": current["refresh_token"]})[0]

assert denied(sibling_auth) and denied(sibling_rest) and denied(sibling_refresh), "sibling native session not invalidated"
assert auth("/user", other["access_token"])[0] == 200 and rest(other["access_token"]) == 200, "unrelated account affected"
assert denied(auth("/token?grant_type=password", data={"email": email, "password": original_password})[0]), "old password still valid"
fresh = login(email, new_password)
assert fresh["access_token"] != current["access_token"] and fresh["refresh_token"] != current["refresh_token"], "fresh sign-in retained old credentials"
assert auth("/user", fresh["access_token"])[0] == 200 and rest(fresh["access_token"]) == 200, "fresh sign-in not authorized"

print("PASSWORD_UPDATE_WRONG_NONCE_DENIED" if nonce_mode else "PASSWORD_UPDATE_WRONG_CURRENT_DENIED")
print("PASSWORD_UPDATE_FRESH_LOGIN_AND_UNRELATED_CONTROL_PASS")
print("PASSWORD_UPDATE_OTHER_SESSIONS_TERMINATED_PASS")
print("PASSWORD_UPDATE_PRE_REAUTH_AUTH_STATUS", old_auth)
print("PASSWORD_UPDATE_PRE_REAUTH_REST_STATUS", old_rest)
print("PASSWORD_UPDATE_PRE_REAUTH_REFRESH_STATUS", old_refresh)
if not all(denied(s) for s in (old_auth, old_rest, old_refresh)):
    raise SystemExit("NATIVE_PASSWORD_REAUTH_CURRENT_SESSION_INVALIDATION_FAIL")
print("NATIVE_PASSWORD_REAUTH_CURRENT_SESSION_INVALIDATION_PASS")
if nonce_mode: print("NATIVE_REQUIRED_NONCE_REAUTH_INVALIDATION_PASS")
