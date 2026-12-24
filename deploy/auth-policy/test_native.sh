#!/usr/bin/env bash
# No production network, volumes, user records or secrets are used.
set -euo pipefail
[[ $# == 3 ]] || { echo "Usage: $0 AUTH_IMAGE POSTGRES_IMAGE baseline|blocklist"; exit 64; }
auth="$1"; db="$2"; mode="$3"
[[ "$mode" == baseline || "$mode" == blocklist ]]
docker image inspect "$auth" "$db" spark-scanner-local:v3 >/dev/null
suffix="$(openssl rand -hex 5)"
net="spark-auth-check-$suffix"; pg="$net-db"; api="$net-api"
cleanup() {
  docker rm -f -v "$api" "$pg" >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create --internal "$net" >/dev/null
pw="$(openssl rand -hex 24)"
jwt="$(openssl rand -hex 32)"
docker run -d --name "$pg" --network "$net" --network-alias db --memory 1g \
  -e "POSTGRES_PASSWORD=$pw" "$db" >/dev/null
for i in $(seq 1 60); do docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 2; done
docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null
docker exec "$pg" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA IF NOT EXISTS auth;' >/dev/null
docker run -d --name "$api" --network "$net" --network-alias api --memory 1g \
  -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL=http://api:9999 \
  -e GOTRUE_SITE_URL=http://api:9999 -e GOTRUE_DB_DRIVER=postgres \
  -e "GOTRUE_DB_DATABASE_URL=postgres://postgres:$pw@db:5432/postgres?sslmode=disable" \
  -e GOTRUE_DB_NAMESPACE=auth -e "GOTRUE_JWT_SECRET=$jwt" -e GOTRUE_JWT_EXP=3600 \
  -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true \
  -e GOTRUE_PASSWORD_MIN_LENGTH=8 -e GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD=true \
  "$auth" >/dev/null
docker run --rm -i --network "$net" --entrypoint python3 spark-scanner-local:v3 -B - "$mode" <<'PY'
import json,time,urllib.request,urllib.error,sys
def req(path, data=None, token=None, method=None):
    hd={"Content-Type":"application/json"}
    if token: hd["Authorization"]="Bearer "+token
    r=urllib.request.Request("http://api:9999"+path,None if data is None else json.dumps(data).encode(),hd,method=method)
    try:
        with urllib.request.urlopen(r,timeout=5) as h: return h.status,json.load(h)
    except urllib.error.HTTPError as e:
        try: return e.code,json.load(e)
        except Exception: return e.code,{}
for i in range(60):
    try:
        if req("/health")[0]==200: break
    except Exception: time.sleep(2)
else: raise SystemExit("Auth startup failed")
email="spark-asvs-test@example.invalid"
old="uncommon-fixture-25-old"; new="uncommon-fixture-25-new"
s,d=req("/signup",{"email":email,"password":"abcdefg"})
assert s>=400,(s,"short accepted")
if sys.argv[1]=="blocklist":
    s,d=req("/signup",{"email":email,"password":"12345678"})
    assert s>=400,(s,"common signup accepted")
s,d=req("/signup",{"email":email,"password":old})
assert s==200,(s,d.get("code"))
s,d=req("/token?grant_type=password",{"email":email,"password":old})
assert s==200,(s,d.get("code"))
token=d["access_token"]
for body in [{"password":new},{"password":new,"current_password":"not-correct"}]:
    s,d=req("/user",body,token,"PUT")
    assert s>=400,(s,"current password bypass")
if sys.argv[1]=="blocklist":
    s,d=req("/user",{"password":"12345678","current_password":old},token,"PUT")
    assert s>=400,(s,"common change accepted")
s,d=req("/user",{"password":new,"current_password":old},token,"PUT")
assert s==200,(s,d.get("code"))
assert req("/token?grant_type=password",{"email":email,"password":new})[0]==200
assert req("/token?grant_type=password",{"email":email,"password":old})[0]>=400
print("NATIVE_AUTH_PASS",sys.argv[1])
PY
