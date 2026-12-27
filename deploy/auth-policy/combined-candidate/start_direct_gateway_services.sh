#!/usr/bin/env bash
# Continue only the generated isolated Test fixture. No host/public ports.
set -euo pipefail
set +x
umask 077
[[ "$(hostname -s)" == spark-pentest && "$PWD" == /root/spark-gateway-fixture-20261227 ]] || exit 65
[[ -f fixture-runtime.env && ! -e fixture-edge.env ]] || exit 65
source fixture-runtime.env
[[ "$(docker network inspect -f '{{.Internal}} {{index .Labels "spark.asvs.edge-fixture"}}' "$NET_ID")" == "true 1" ]] || exit 65
for id in "$PG_ID" "$AUTH_ID"; do
  [[ "$(docker inspect -f '{{index .Config.Labels "spark.asvs.edge-fixture"}}' "$id")" == 1 ]] || exit 65
done
net="$(docker network inspect -f '{{.Name}}' "$NET_ID")"
src=/tmp/spark-combined-3e16aa8
[[ -d "$src/supabase/functions/password-login" && -d "$src/node_modules" ]] || exit 65
docker image inspect denoland/deno:2.9.10 nginx:1.28-alpine postgrest/postgrest:v14.18 python:3.13-slim >/dev/null
# Pre-cache dependency graph on separate ordinary container without any
# fixture credentials, database or production network membership.
mkdir -p deno-cache
if [[ -f "$src/deno.lock" && ! -f deno-cache/deno.lock ]]; then cp "$src/deno.lock" deno-cache/deno.lock; fi
docker run --rm --network bridge --user 0:0 -e DENO_DIR=/cache -v "$PWD/deno-cache:/cache" -v "$src:/src:ro" -w /src --entrypoint deno denoland/deno:2.9.10 cache --lock=/cache/deno.lock --node-modules-dir=none supabase/functions/password-login/index.ts >deno-cache.log 2>&1
echo "Deno dependencies cached"
# Synthetic account; use only the generated fixture Auth service.
email=asvs-fixture@example.invalid
password="SparkFixture-$(openssl rand -hex 18)"
pepper="$(openssl rand -hex 32)"
anon="$(JWT_SECRET="$JWT_SECRET" python3 - <<'PY'
import os,json,base64,hmac,hashlib,time
def b(v):return base64.urlsafe_b64encode(v).rstrip(b'=').decode()
a=b(json.dumps({'typ':'JWT','alg':'HS256'}).encode())+'.'+b(json.dumps({'iss':'supabase','role':'anon','iat':int(time.time()),'exp':int(time.time())+86400}).encode())
print(a+'.'+b(hmac.new(os.environ['JWT_SECRET'].encode(),a.encode(),hashlib.sha256).digest()))
PY
)"
uid="$(docker run --rm --network "$NET_ID" -e "EMAIL=$email" -e "PASSWORD=$password" --entrypoint python3 python:3.13-slim -c 'import json,os,urllib.request,uuid; req=urllib.request.Request("http://auth:9999/signup",json.dumps({"email":os.environ["EMAIL"],"password":os.environ["PASSWORD"]}).encode(),{"Content-Type":"application/json"}); d=json.load(urllib.request.urlopen(req,timeout=20)); print(uuid.UUID(d.get("user",d)["id"]))')"
[[ "$uid" =~ ^[0-9a-f-]{36}$ ]] || exit 65
# Apply exact tracked gateway context migration and fixture-only seed.
docker exec -i "$PG_ID" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 <"$src/supabase/migrations/20261226190001_native_password_code_gateway.sql" >/dev/null
docker exec -i "$PG_ID" psql -X -U postgres -d postgres -v ON_ERROR_STOP=1 -v "uid=$uid" -v "email=$email" -v "pepper=$pepper" -v "pgrstpw=$FIXTURE_PW" >/dev/null <<'SQL'
INSERT INTO public.auth_security_settings(id,username_login,email_login,phone_login,session_management_enabled) VALUES(1,true,true,false,true);
INSERT INTO public.system_config(section,key,value) VALUES ('security','phone_auth_pepper',:'pepper'), ('security','phone_login_allowed_origins','https://spark-app.localhost:18443,https://spark-auth.localhost:19443');
INSERT INTO public.profiles(user_id,email,normalized_email,username,normalized_username,full_name,account_status,is_active,profile_completion_status) VALUES(:'uid'::uuid,:'email',:'email','asvs-fixture','asvs-fixture','Synthetic ASVS fixture','ACTIVE',true,'COMPLETE');
ALTER ROLE authenticator LOGIN PASSWORD :'pgrstpw';
GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
SQL
echo "Synthetic account and genuine gateway schema seeded"
# Build the actual frontend with generated fixture anon key only. No private
# gateway code key or fixture database password exported to Vite.
(
 cd "$src"
 # Only generated public static assets; runtime secrets stay mode 0600.
 umask 022
 VITE_SUPABASE_URL=https://spark-app.localhost:18443 VITE_SUPABASE_ANON_KEY="$anon" VITE_SPARK_NATIVE_PASSWORD_CODE_ENABLED=true VITE_SPARK_NATIVE_PASSWORD_CODE_CLIENT=spark-test-browser VITE_SPARK_NATIVE_PASSWORD_CODE_REDIRECT=https://spark-app.localhost:18443/auth/callback VITE_SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN=https://spark-auth.localhost:19443 node node_modules/vite/bin/vite.js build
) >fixture-ui-build.log 2>&1
echo "Actual frontend build succeeded"
mkdir -m 700 tls
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj '/CN=Spark isolated fixture CA' -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign' -addext 'subjectKeyIdentifier=hash' -keyout tls/ca.key -out tls/ca.crt >tls-build.log 2>&1
openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj '/CN=spark-app.localhost' -keyout tls/tls.key -out tls/tls.csr >>tls-build.log 2>&1
cat >tls/ext.cnf <<'EXT'
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature
extendedKeyUsage=serverAuth
subjectAltName=DNS:spark-app.localhost,DNS:spark-auth.localhost
subjectKeyIdentifier=hash
authorityKeyIdentifier=keyid,issuer
EXT
openssl x509 -req -in tls/tls.csr -CA tls/ca.crt -CAkey tls/ca.key -CAcreateserial -days 2 -extfile tls/ext.cnf -out tls/tls.crt >>tls-build.log 2>&1
openssl verify -x509_strict -purpose sslserver -CAfile tls/ca.crt -verify_hostname spark-app.localhost tls/tls.crt
openssl verify -x509_strict -purpose sslserver -CAfile tls/ca.crt -verify_hostname spark-auth.localhost tls/tls.crt
# Browser joins proxy container's isolated namespace. These ports are never
# published to host or LAN. Exact hostname and TLS identity stay independent.
sed -e 's/listen 8443 ssl/listen 18443 ssl/' -e 's/listen 9443 ssl/listen 19443 ssl/' "$src/deploy/auth-policy/combined-candidate/edge_fixture_nginx.conf" >fixture-nginx.conf
rest_id="$(docker run -d --pull=never --name "$net-rest" --label spark.asvs.edge-fixture=1 --network "$NET_ID" --network-alias rest --memory 256m \
  -e "PGRST_DB_URI=postgres://authenticator:$FIXTURE_PW@db:5432/postgres" -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$JWT_SECRET" -e PGRST_DB_EXTRA_SEARCH_PATH=extensions postgrest/postgrest:v14.18)"
edge_id="$(docker run -d --pull=never --name "$net-edge" --label spark.asvs.edge-fixture=1 --network "$NET_ID" --network-alias edge --user 0:0 --memory 512m \
 -e DENO_DIR=/cache -e "SUPABASE_DB_URL=postgres://postgres:$FIXTURE_PW@db:5432/postgres" -e SUPABASE_URL=http://proxy:8000 -e "SUPABASE_ANON_KEY=$anon" \
 -e SPARK_NATIVE_PASSWORD_CODE_ENABLED=true -e SPARK_NATIVE_PASSWORD_CODE_CLIENT=spark-test-browser -e SPARK_NATIVE_PASSWORD_CODE_REDIRECT=https://spark-app.localhost:18443/auth/callback -e SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN=https://spark-auth.localhost:19443 -e "SPARK_NATIVE_PASSWORD_CODE_KEY=$CODE_KEY" \
 -v "$PWD/deno-cache:/cache" -v "$src:/src:ro" -w /src --entrypoint deno denoland/deno:2.9.10 \
 run --lock=/cache/deno.lock --frozen --node-modules-dir=none --cached-only --allow-env --allow-net=auth:9999,db:5432,proxy:8000,0.0.0.0:8000 supabase/functions/password-login/index.ts)"
proxy_id="$(docker run -d --pull=never --name "$net-proxy" --label spark.asvs.edge-fixture=1 --network "$NET_ID" --network-alias proxy --memory 128m \
 -v "$PWD/fixture-nginx.conf:/etc/nginx/nginx.conf:ro" -v "$PWD/tls/tls.crt:/fixture/tls.crt:ro" -v "$PWD/tls/tls.key:/fixture/tls.key:ro" -v "$src/dist:/srv/spark:ro" nginx:1.28-alpine)"
printf 'REST_ID=%s\nEDGE_ID=%s\nPROXY_ID=%s\nFIXTURE_EMAIL=%s\nFIXTURE_PASSWORD=%s\nANON_KEY=%s\n' "$rest_id" "$edge_id" "$proxy_id" "$email" "$password" "$anon" >fixture-edge.env
chmod 600 fixture-edge.env
for id in "$rest_id" "$edge_id" "$proxy_id"; do
  docker inspect -f 'service={{.Name}} running={{.State.Running}}' "$id"
done
echo "Gateway stack prepared; no ports published. Run actual acceptance tests next."
