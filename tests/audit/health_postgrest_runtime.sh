#!/usr/bin/env bash
# Isolated GitHub Actions fixture. Use ONLY a disposable local PostgreSQL.
# Image matches Supabase self-hosted/v0.8.7 official docker/docker-compose.yml.
set -euo pipefail
export PGPASSWORD=synthetic-test-only
psql=(psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1)
name="spark-health-pgrst-$$"
cleanup(){ docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
"${psql[@]}" <<'SQL'
do $$ begin
  if to_regclass('public.meetings') is not null then
    raise exception 'Health fixture requires an isolated database';
  end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create role authenticator login noinherit password 'synthetic-authenticator-only';
grant anon, authenticated, service_role to authenticator;
grant usage on schema public to anon, authenticated, service_role;
create table public.meetings(id uuid primary key, secret_text text);
insert into public.meetings values('00000000-0000-0000-0000-000000000001','synthetic-private-fixture');
revoke all on public.meetings from public, anon, authenticated, service_role;
SQL
"${psql[@]}" -f supabase/migrations/20261228094000_spark_database_health_probe.sql
export PGRST_TEST_SECRET="$(python3 -c 'import secrets;print(secrets.token_hex(32))')"
docker run -d --name "$name" --cap-drop ALL --security-opt no-new-privileges --network host \
  -e PGRST_DB_URI='postgresql://authenticator:synthetic-authenticator-only@127.0.0.1:5432/postgres' \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e PGRST_JWT_SECRET="$PGRST_TEST_SECRET" \
  -e PGRST_SERVER_HOST=127.0.0.1 -e PGRST_SERVER_PORT=3000 \
  postgrest/postgrest:v14.18
python3 - <<'PY'
import os,json,time,hmac,hashlib,base64,urllib.request,urllib.error,subprocess
base='http://127.0.0.1:3000'
def b64(x):return base64.urlsafe_b64encode(x).rstrip(b'=').decode()
def jwt(role):
    signing=b64(b'{"alg":"HS256","typ":"JWT"}')+'.'+b64(json.dumps(dict(role=role,exp=int(time.time())+120)).encode())
    return signing+'.'+b64(hmac.new(os.environ['PGRST_TEST_SECRET'].encode(),signing.encode(),hashlib.sha256).digest())
opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def request(path,role=None,method='GET'):
    headers={'Authorization':'Bearer '+jwt(role)} if role else {}
    req=urllib.request.Request(base+path,headers=headers,method=method)
    try:
        with opener.open(req,timeout=3) as response:return response.status,json.load(response)
    except urllib.error.HTTPError as error:
        return error.code,json.load(error)
for _ in range(60):
    try:
        status,body=request('/rpc/spark_database_health_v1','anon')
        if status==200:break
    except (urllib.error.URLError,TimeoutError):pass
    time.sleep(.5)
else:raise AssertionError('PostgREST health RPC failed to become ready')
assert status==200 and body is True, (status,body)
assert request('/rpc/spark_database_health_v1')==(200,True)
for role,path in [('anon','/meetings?select=id'),('authenticated','/rpc/spark_database_health_v1'),('service_role','/rpc/spark_database_health_v1')]:
    status,body=request(path,role)
    assert status in (401,403,404), (role,path,status,body)
    assert 'synthetic-private-fixture' not in json.dumps(body)
subprocess.run(['psql','-h','127.0.0.1','-U','postgres','-v','ON_ERROR_STOP=1','-c','alter table public.meetings rename column id to missing_id'],check=True)
assert request('/rpc/spark_database_health_v1','anon')==(200,False)
print('REAL_POSTGREST_ANON_BOOLEAN_PROBE_PASS')
PY
