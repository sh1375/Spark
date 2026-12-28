#!/usr/bin/env bash
# Isolated GitHub Actions fixture. Use ONLY a disposable local PostgreSQL.
# Image matches Supabase self-hosted/v0.8.7 official Docker compose.
set -euo pipefail
export PGPASSWORD=synthetic-test-only
psql=(psql -h 127.0.0.1 -U postgres -v ON_ERROR_STOP=1)
name="spark-csp-pgrst-$$"
cleanup(){ docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT
"${psql[@]}" <<'SQL'
do $$ begin
  if to_regclass('public.csp_violations') is not null then
    raise exception 'CSP fixture requires an isolated database';
  end if;
end $$;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create role authenticator login noinherit password 'synthetic-authenticator-only';
grant anon, authenticated, service_role to authenticator;
grant usage on schema public to anon, authenticated, service_role;
create schema private;
create table public.csp_violations(
  document_uri text,referrer text,blocked_uri text,violated_directive text,effective_directive text,
  original_policy text,disposition text,status_code integer,source_file text,line_number integer,
  column_number integer,raw_report jsonb,
  check(line_number is distinct from 13)
);
SQL
"${psql[@]}" -f supabase/migrations/20261227233100_csp_report_budget.sql
"${psql[@]}" -f supabase/migrations/20261228094500_csp_scoped_report_ingress.sql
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
def request(path,body=None,role='anon'):
    headers={'Authorization':'Bearer '+jwt(role)}
    if body is not None:headers['Content-Type']='application/json'
    req=urllib.request.Request(base+path,headers=headers,data=None if body is None else json.dumps(body).encode())
    try:
        with opener.open(req,timeout=3) as response:return response.status,json.load(response)
    except urllib.error.HTTPError as error:
        return error.code,json.load(error)
def submit(reports,role='anon'):return request('/rpc/spark_submit_csp_reports_v1',{'p_reports':reports},role)
good=dict(document_uri='https://app.test',referrer=None,blocked_uri='https://cdn.test:8443',
    violated_directive='script-src',effective_directive='script-src-elem',original_policy=None,
    disposition='enforce',status_code=200,source_file=None,line_number=3,column_number=4)
for _ in range(60):
    try:
        status,body=submit([good])
        if status==200:break
    except (urllib.error.URLError,TimeoutError):pass
    time.sleep(.5)
else:raise AssertionError('PostgREST CSP RPC failed to become ready')
assert status==200 and body is True, (status,body)
for key,value in [('document_uri','https://app.test/token?secret=1'),('referrer','https://user:token@app.test'),('raw_report',{'secret':'value'}),('original_policy','nonce-secret'),('violated_directive','script-src nonce-secret'),('line_number',2147483648)]:
    assert submit([dict(good,**{key:value})])==(200,False)
for path,body,role in [('/csp_violations?select=*',None,'anon'),('/csp_violations',{'raw_report':{'raw':'forbidden'}},'anon'),('/rpc/spark_claim_csp_report_budget_v1',{'p_count':1},'anon'),('/rpc/spark_submit_csp_reports_v1',{'p_reports':[good]},'authenticated'),('/rpc/spark_submit_csp_reports_v1',{'p_reports':[good]},'service_role')]:
    status,result=request(path,body,role)
    assert status in (401,403,404), (path,role,status,result)
status,_=submit([good,dict(good,line_number=13)])
assert status>=400, status
def sql(query):
    return subprocess.check_output(['psql','-h','127.0.0.1','-U','postgres','-A','-t','-v','ON_ERROR_STOP=1','-c',query],text=True).strip()
assert sql('select count(*) from public.csp_violations')=='1'
assert sql('select admitted from private.spark_csp_report_budget_v1')=='1'
sql("update private.spark_csp_report_budget_v1 set window_start=clock_timestamp()+interval '1 hour',admitted=599")
assert submit([good,good])==(200,False)
assert submit([good])==(200,True)
assert submit([good])==(200,False)
assert sql('select count(*) from public.csp_violations')=='2'
assert sql('select admitted from private.spark_csp_report_budget_v1')=='600'
print('REAL_POSTGREST_CSP_NARROW_ATOMIC_BUDGET_PASS')
PY
