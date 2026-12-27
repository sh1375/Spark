#!/usr/bin/env bash
# Actual two-origin Edge + GoTrue TOTP joint candidate test. Independent
# synthetic user; never use the browser fixture user or real user records.
set -euo pipefail
set +x
umask 077
[[ "$(hostname -s)" == spark-pentest && "$PWD" == /root/spark-gateway-fixture-20261227 ]] || exit 65
source fixture-runtime.env
source fixture-edge.env
[[ "$(docker network inspect -f '{{.Internal}} {{index .Labels "spark.asvs.edge-fixture"}}' "$NET_ID")" == "true 1" ]] || exit 65
for id in "$PG_ID" "$AUTH_ID" "$EDGE_ID" "$PROXY_ID" "$REST_ID"; do
 [[ "$(docker inspect -f '{{index .Config.Labels "spark.asvs.edge-fixture"}} {{.State.Running}}' "$id")" == "1 true" ]] || exit 65
done
# Separate synthetic user; native signup in isolated service.
email="asvs-mfa-$(openssl rand -hex 6)@example.invalid"
password="SparkFixture-$(openssl rand -hex 18)"
uid="$(docker run --rm --network "$NET_ID" -e "EMAIL=$email" -e "PASSWORD=$password" --entrypoint python3 python:3.13-slim -c 'import json,os,urllib.request,uuid; req=urllib.request.Request("http://auth:9999/signup",json.dumps({"email":os.environ["EMAIL"],"password":os.environ["PASSWORD"]}).encode(),{"Content-Type":"application/json"}); d=json.load(urllib.request.urlopen(req,timeout=20)); print(uuid.UUID(d.get("user",d)["id"]))')"
[[ "$uid" =~ ^[0-9a-f-]{36}$ ]] || exit 65
docker exec -i "$PG_ID" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -v "uid=$uid" -v "email=$email" >/dev/null <<'SQL'
INSERT INTO public.profiles(user_id,email,normalized_email,full_name,account_status,is_active,profile_completion_status) VALUES(:'uid'::uuid,:'email',:'email','Synthetic MFA fixture','ACTIVE',true,'COMPLETE');
SQL
src=/tmp/spark-combined-3e16aa8/deploy/auth-policy/combined-candidate/edge_browser_probe.py
python3 - "$src" >edge-mfa-probe.py <<'PY'
import sys,pathlib
s=pathlib.Path(sys.argv[1]).read_text()
a=s.index('for origin,route in')
print(s[:a].replace('from playwright.sync_api import sync_playwright',''))
PY
cat >>edge-mfa-probe.py <<'PY'
import hmac,struct,time
def claims(token):
    payload=token.split('.')[1]
    return json.loads(base64.urlsafe_b64decode(payload+'='*((4-len(payload)%4)%4)))
v=b64(secrets.token_bytes(32));state=b64(secrets.token_bytes(32))
common={'client_id':client,'redirect_uri':callback,'state':state}
begin={**common,'operation':'authorize','method':'email','identifier':email,'password':password,'code_challenge':b64(hashlib.sha256(v.encode()).digest()),'code_challenge_method':'S256'}
status,d,_=request(auth,endpoint,begin,source=auth)
check('real Edge MFA account authorize',status==200 and d.get('code') and 'access_token' not in d)
status,d,_=request(app,endpoint,{**common,'operation':'exchange','code':d['code'],'code_verifier':v},source=app)
check('real Edge MFA account exchange',status==200 and d.get('access_token') and d.get('refresh_token'))
old=d['access_token'];old_refresh=d['refresh_token']
check('pre-MFA generation zero',claims(old).get('aal')=='aal1' and claims(old).get('spark_auth_generation',0)==0)
status,factor,_=request(app,'/auth/v1/factors',{'factor_type':'totp','friendly_name':'isolated fixture'},token=old,source=app)
check('native TOTP enrollment over actual proxy',status==200)
fid=factor['id'];secret=factor['totp']['secret']
status,challenge,_=request(app,'/auth/v1/factors/'+fid+'/challenge',{},token=old,source=app)
check('native challenge',status==200)
if time.time()%30>25:time.sleep(6)
k=base64.b32decode(secret.upper()+'='*((8-len(secret)%8)%8));digest=hmac.new(k,struct.pack('>Q',int(time.time())//30),hashlib.sha1).digest()
off=digest[-1]&15
code=str((struct.unpack('>I',digest[off:off+4])[0]&0x7fffffff)%1000000).zfill(6)
status,mfa,_=request(app,'/auth/v1/factors/'+fid+'/verify',{'challenge_id':challenge['id'],'code':code},token=old,source=app)
check('native TOTP verify over actual proxy',status==200 and mfa.get('access_token') and mfa.get('refresh_token'))
new=mfa['access_token']
check('generation one and same canonical session',claims(new).get('spark_auth_generation')==1 and claims(new).get('aal')=='aal2' and claims(new).get('session_id')==claims(old).get('session_id'))
check('old access token revoked',denied(request(app,'/auth/v1/user',token=old,source=app)[0]))
check('old refresh token revoked',denied(request(app,'/auth/v1/token?grant_type=refresh_token',{'refresh_token':old_refresh},source=app)[0]))
check('new access accepted',request(app,'/auth/v1/user',token=new,source=app)[0]==200)
status,renew,_=request(app,'/auth/v1/token?grant_type=refresh_token',{'refresh_token':mfa['refresh_token']},source=app)
check('new refresh accepted',status==200 and claims(renew['access_token']).get('spark_auth_generation')==1)
PY
docker run --rm --pull=never --network "container:$PROXY_ID" --memory 256m \
  -e SPARK_TEST_APP_ORIGIN=https://spark-app.localhost:18443 -e SPARK_TEST_AUTH_ORIGIN=https://spark-auth.localhost:19443 \
  -e SPARK_TEST_NATIVE_CLIENT=spark-test-browser -e "SPARK_TEST_EMAIL=$email" -e "SPARK_TEST_PASSWORD=$password" \
  -e "SPARK_TEST_ANON_KEY=$ANON_KEY" -e SPARK_TEST_CA=/fixture/ca.crt \
  -v "$PWD/tls/ca.crt:/fixture/ca.crt:ro" -v "$PWD/edge-mfa-probe.py:/fixture/probe.py:ro" \
  --entrypoint sh python:3.13-slim -c 'printf "127.0.0.1 spark-app.localhost spark-auth.localhost\n" >> /etc/hosts; exec python3 -B /fixture/probe.py'
docker exec -i "$PG_ID" psql -X -U postgres -d postgres -At -v ON_ERROR_STOP=1 -v "uid=$uid" <<'SQL'
select exists(select 1 from private.password_gateway_session_authorizations g join public.session_security_state s on s.session_id=g.session_id and s.user_id=g.user_id join auth.sessions a on a.id=s.session_id and a.user_id=s.user_id where g.user_id=:'uid'::uuid and s.revoked_at is null);
SQL
echo "Actual Edge-to-native-TOTP proof completed; all protected services remain separate."
