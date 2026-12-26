#!/usr/bin/env bash
# No production network, volumes, user records or secrets are used.
set -euo pipefail
[[ $# == 3 || ( $# == 4 && ( "$4" == --jwt || "$4" == --mfa || "$4" == --password-reauth || "$4" == --password-reauth-nonce ) ) ]] || { echo "Usage: $0 AUTH_IMAGE POSTGRES_IMAGE POSTGREST_IMAGE [--jwt|--mfa|--password-reauth|--password-reauth-nonce]"; exit 64; }
auth="$1"; db="$2"; restimg="$3"
require_current=true; require_nonce=false
if [[ "${4:-}" == --password-reauth-nonce ]]; then require_current=false; require_nonce=true; fi
root="$(cd "$(dirname "$0")/../.." && pwd)"
pythonimg="${SPARK_TEST_PYTHON_IMAGE:-spark-scanner-local:v3}"
docker image inspect "$auth" "$db" "$restimg" "$pythonimg" >/dev/null
suffix="$(openssl rand -hex 5)"
net="spark-session-check-$suffix"; pg="$net-db"; api="$net-api"; rest="$net-rest"
cleanup() {
  rc=$?; if test "$rc" != 0; then docker logs --tail 8 "$api" 2>&1 || true; fi
  docker rm -f -v "$rest" "$api" "$pg" >/dev/null 2>&1 || true
  docker network rm "$net" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker network create --internal --label spark.asvs.fixture=1 "$net" >/dev/null
[[ "$(docker network inspect -f '{{.Internal}}' "$net")" == true ]] || { echo "REFUSED: expected isolated fixture network"; exit 65; }
pw="$(openssl rand -hex 24)"
jwt="$(openssl rand -hex 32)"
docker run --pull=never -d --name "$pg" --network "$net" --network-alias db --memory 1g \
  -e "POSTGRES_PASSWORD=$pw" "$db" >/dev/null
for i in $(seq 1 60); do docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1 && break; sleep 2; done
docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres >/dev/null
docker exec "$pg" psql -U postgres -d postgres -v ON_ERROR_STOP=1 -c 'CREATE SCHEMA IF NOT EXISTS auth; ALTER ROLE postgres SET search_path TO auth, public;' >/dev/null
docker run --pull=never -d --name "$api" --network "$net" --network-alias api --memory 1g \
  -e GOTRUE_API_HOST=0.0.0.0 -e GOTRUE_API_PORT=9999 -e API_EXTERNAL_URL=http://api:9999 \
  -e GOTRUE_SITE_URL=http://api:9999 -e GOTRUE_DB_DRIVER=postgres \
  -e "GOTRUE_DB_DATABASE_URL=postgres://postgres:$pw@db:5432/postgres?sslmode=disable" \
  -e GOTRUE_JWT_AUD=authenticated -e GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated -e GOTRUE_DB_NAMESPACE=auth -e "GOTRUE_JWT_SECRET=$jwt" -e GOTRUE_JWT_EXP=3600 \
  -e GOTRUE_EXTERNAL_EMAIL_ENABLED=true -e GOTRUE_MAILER_AUTOCONFIRM=true \
  -e GOTRUE_PASSWORD_MIN_LENGTH=8 -e "GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD=$require_current" \
  -e "GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_REAUTHENTICATION=$require_nonce" \
  -e GOTRUE_MFA_TOTP_ENROLL_ENABLED=true -e GOTRUE_MFA_TOTP_VERIFY_ENABLED=true \
  "$auth" >/dev/null

# Wait for migrations in the isolated GoTrue instance. No production service is touched.
for i in $(seq 1 60); do
  if docker exec "$pg" psql -U postgres -Atc "select to_regclass('auth.sessions') is not null and to_regclass('auth.refresh_tokens') is not null" | grep -qx t; then break; fi
  sleep 2
done
docker run --pull=never --rm --network "$net" --entrypoint python3 "$pythonimg" -B -c 'import urllib.request,time
for i in range(60):
 try:
  if urllib.request.urlopen("http://api:9999/health",timeout=3).status==200: break
 except Exception: time.sleep(2)
else: raise SystemExit("Auth startup failed")'
# Native auth and refresh token tables are real; small Spark fixtures model the production contract.
docker exec -i "$pg" psql -U postgres -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE authenticator NOINHERIT LOGIN;
GRANT anon, authenticated, service_role TO authenticator;
CREATE SCHEMA storage;
CREATE OR REPLACE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE SQL STABLE AS $f$ SELECT COALESCE(NULLIF(current_setting('request.jwt.claims',true),''),'{}')::jsonb $f$;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE SQL STABLE AS $f$ SELECT NULLIF(auth.jwt()->>'sub','')::uuid $f$;
GRANT USAGE ON SCHEMA public,auth,storage TO anon,authenticated,service_role;
CREATE TABLE public.profiles(user_id uuid PRIMARY KEY,full_name text,account_status text,is_active boolean,profile_completion_status text,registration_source text,auth_epoch bigint DEFAULT 0,is_admin boolean DEFAULT false,is_security_admin boolean DEFAULT false);
CREATE TABLE public.session_security_state(session_id uuid PRIMARY KEY,user_id uuid,auth_epoch bigint,idle_expiry_at timestamptz,absolute_expiry_at timestamptz,revoked_at timestamptz,revoke_reason text);
CREATE TABLE public.security_audit_events(actor_user_id uuid,target_user_id uuid,event_type text,event_category text,severity text,result text,metadata jsonb);
CREATE TABLE public.session_probe(id int PRIMARY KEY);
INSERT INTO public.session_probe VALUES(1);
CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
CREATE TABLE storage.buckets(id text PRIMARY KEY);
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_security_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.session_probe ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.buckets ENABLE ROW LEVEL SECURITY;
GRANT SELECT ON public.session_probe,storage.objects,storage.buckets TO authenticated;
GRANT ALL ON public.profiles TO service_role;
CREATE POLICY probe_read ON public.session_probe TO authenticated USING(true);
CREATE POLICY storage_read ON storage.objects TO authenticated USING(true);
CREATE POLICY buckets_read ON storage.buckets TO authenticated USING(true);
CREATE OR REPLACE FUNCTION public.revoke_all_sessions(p_user_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_count int;
BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='all_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL;
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_all_sessions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_all_sessions(uuid) TO service_role;
CREATE FUNCTION public.revoke_session_security_state(p_session_id uuid,p_user_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_updated int; BEGIN
 IF p_session_id IS NULL OR p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason=COALESCE(p_reason,'user_revoke') WHERE session_id=p_session_id AND user_id=p_user_id AND revoked_at IS NULL RETURNING 1 INTO v_updated;
 IF v_updated IS NULL THEN RETURN jsonb_build_object('ok',false,'error','NOT_FOUND'); END IF;
 RETURN jsonb_build_object('ok',true);
END;
$function$;
CREATE FUNCTION public.revoke_other_sessions(p_user_id uuid,p_keep_session_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_count int; BEGIN
 IF p_user_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 UPDATE public.session_security_state SET revoked_at=now(), revoke_reason='other_sessions' WHERE user_id=p_user_id AND revoked_at IS NULL AND (p_keep_session_id IS NULL OR session_id <> p_keep_session_id);
 GET DIAGNOSTICS v_count=ROW_COUNT;
 RETURN jsonb_build_object('ok',true,'revoked_count',v_count);
END;
$function$;
CREATE FUNCTION public.admin_revoke_user_session(p_admin_user_id uuid,p_target_user_id uuid,p_session_id uuid,p_reason text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $function$
DECLARE v_updated integer;
BEGIN
 IF p_admin_user_id IS NULL OR p_target_user_id IS NULL OR p_session_id IS NULL THEN RETURN jsonb_build_object('ok',false,'error','INVALID_PARAMS'); END IF;
 IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE user_id = p_admin_user_id AND is_security_admin IS TRUE AND is_active IS TRUE AND account_status = 'ACTIVE') THEN RETURN jsonb_build_object('ok',false,'error','ADMIN_ROLE_REQUIRED'); END IF;
 UPDATE public.session_security_state SET revoked_at = now(), revoke_reason = COALESCE(p_reason,'admin_revoke') WHERE session_id = p_session_id AND user_id = p_target_user_id AND revoked_at IS NULL RETURNING 1 INTO v_updated;
 IF v_updated IS NULL THEN RETURN jsonb_build_object('ok',false,'error','SESSION_NOT_FOUND_OR_ALREADY_REVOKED'); END IF;
 INSERT INTO public.security_audit_events(actor_user_id,target_user_id,event_type,event_category,severity,result,metadata)
 VALUES(p_admin_user_id,p_target_user_id,'admin_session_revoke','session','warning','success',jsonb_build_object('session_id',p_session_id,'reason',p_reason));
 RETURN jsonb_build_object('ok',true);
END;
$function$;
REVOKE ALL ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.admin_revoke_user_session(uuid,uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.revoke_session_security_state(uuid,uuid,text),public.revoke_other_sessions(uuid,uuid),public.admin_revoke_user_session(uuid,uuid,uuid,text) TO service_role;
SQL
docker exec "$pg" psql -U postgres -v ON_ERROR_STOP=1 -c "ALTER ROLE authenticator PASSWORD '$pw';" >/dev/null
for m in 20261225080000_asvs_live_session_guard 20261225080001_asvs_revoke_native_sessions 20261225080002_asvs_targeted_native_revoke; do
  docker exec -i "$pg" psql -U postgres --single-transaction -v ON_ERROR_STOP=1 -f - <"$root/supabase/migrations/$m.sql" >/dev/null
done
# Native tables and targeted revocation checks with synthetic data, rolled back.
docker exec -i "$pg" psql -U postgres -v ON_ERROR_STOP=1 <"$root/tests/database/asvsTargetedNativeRevoke.sql" >/dev/null
echo TARGETED_NATIVE_SQL_PASS
if [[ "${SPARK_TEST_MFA_GENERATION:-0}" == 1 ]]; then
 docker exec -i "$pg" psql -U postgres --single-transaction -v ON_ERROR_STOP=1 -f - <"$root/deploy/auth-policy/mfa-candidate/live_generation_guard.sql"
fi
if [[ "${4:-}" == --password-reauth-nonce ]]; then
 docker exec "$pg" psql -U postgres -v ON_ERROR_STOP=1 -c "ALTER DATABASE postgres SET spark.password_nonce_fixture='enabled';" >/dev/null
 docker exec -i "$pg" psql -U postgres -v ON_ERROR_STOP=1 <<'SQL' >/dev/null
CREATE FUNCTION public.spark_test_age_password_nonce(p_user_id uuid,p_session_id uuid,p_hash text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=''
AS $f$
BEGIN
 IF current_setting('spark.password_nonce_fixture',true) IS DISTINCT FROM 'enabled'
 OR p_hash !~ '^[0-9a-f]{56}
docker run --pull=never -d --name "$rest" --network "$net" --network-alias rest --memory 512m \
  -e "PGRST_DB_URI=postgres://authenticator:$pw@db:5432/postgres" \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$jwt" \
  "$restimg" >/dev/null
docker run --pull=never --rm -i --network "$net" -e "TEST_JWT_SECRET=$jwt" --entrypoint python3 "$pythonimg" -B - <<'PY'
import json,time,urllib.request,urllib.error,os,base64,hmac,hashlib
def req(host,path,data=None,token=None,method=None):
    hd={"Content-Type":"application/json"}
    if token: hd["Authorization"]="Bearer "+token
    r=urllib.request.Request("http://"+host+path,None if data is None else json.dumps(data).encode(),hd,method=method)
    try:
        with urllib.request.urlopen(r,timeout=8) as h:
            b=h.read()
            return h.status,json.loads(b) if b else {}
    except urllib.error.HTTPError as e:
        try: return e.code,json.load(e)
        except Exception: return e.code,{}
def auth(path,data=None,token=None,method=None): return req("api:9999",path,data,token,method)
def rest(path,data=None,token=None,method=None): return req("rest:3000",path,data,token,method)
for i in range(60):
    try:
        if auth("/health")[0]==200 and rest("/")[0] in (200,401): break
    except Exception: time.sleep(2)
else: raise SystemExit("Service startup failed")
def b64(b): return base64.urlsafe_b64encode(b).rstrip(b"=")
raw=b64(json.dumps({"alg":"HS256","typ":"JWT"}).encode())+b"."+b64(json.dumps({"role":"service_role","aud":"authenticated","exp":int(time.time())+600}).encode())
admin=(raw+b"."+b64(hmac.new(os.environ["TEST_JWT_SECRET"].encode(),raw,hashlib.sha256).digest())).decode()
def signup(email):
    s,d=auth("/signup",{"email":email,"password":"uncommon-session-fixture-25"})
    assert s==200,(s,d.get("code"))
    return login(email)
def login(email):
    s,d=auth("/token?grant_type=password",{"email":email,"password":"uncommon-session-fixture-25"})
    assert s==200,(s,d.get("code"))
    return d
def allowed(d): return rest("/session_probe?select=id",token=d["access_token"])[0]==200
def denied(d): return rest("/session_probe?select=id",token=d["access_token"])[0] in (401,403)
def refresh_denied(d):
    s,_=auth("/token?grant_type=refresh_token",{"refresh_token":d["refresh_token"]})
    return 400<=s<500
email1="spark-session-fixture-one@example.invalid";email2="spark-session-fixture-two@example.invalid"
a=signup(email1); b=login(email1); other=signup(email2)
assert allowed(a) and allowed(b) and allowed(other),"live session denied"
assert auth("/logout?scope=local",token=a["access_token"],method="POST")[0] in (200,204)
assert denied(a) and refresh_denied(a) and allowed(b) and allowed(other),"local logout replay or cross-user change"
uid=b["user"]["id"]
s,d=rest("/rpc/revoke_all_sessions",{"p_user_id":uid},admin)
assert s==200 and d["ok"] and d["revoked_count"]>=1,(s,"native revoke")
assert denied(b) and refresh_denied(b) and allowed(other),"global revoke replay or cross-user change"
c=login(email1); assert allowed(c)
# Simulate the app lifecycle's suspension transaction then native revocation.
assert rest("/profiles",{"user_id":uid,"full_name":"Disposable","account_status":"SUSPENDED","is_active":False},admin,"POST")[0] in (200,201,204)
assert denied(c),"disabled account session accepted"
s,d=rest("/rpc/revoke_all_sessions",{"p_user_id":uid},admin)
assert s==200 and d["ok"]
assert refresh_denied(c),"disabled refresh accepted after revoke"
assert rest("/profiles?user_id=eq."+uid,{"account_status":"ACTIVE","is_active":True},admin,"PATCH")[0] in (200,204)
assert denied(c) and refresh_denied(c) and allowed(other),"reactivation restored stale session"
fresh=login(email1);assert allowed(fresh) and allowed(other)
print("NATIVE_SESSION_REST_PASS")
PY

# Optional independent JWT verification using the same proven isolated native services.
if [[ "${4:-}" == --jwt ]]; then
  docker run --pull=never --rm -i --network "$net" --network-alias jwt-key-sink -e "TEST_JWT_SECRET=$jwt" \
    --entrypoint python3 "$pythonimg" -B - < "$root/deploy/auth-policy/jwt_native_probe.py"
fi

if [[ "${4:-}" == --mfa ]]; then
  if [[ "${SPARK_TEST_MFA_GENERATION:-0}" == 1 ]]; then
    docker run --pull=never --rm -i --network "$net" --entrypoint python3 "$pythonimg" -B - < "$root/deploy/auth-policy/mfa-candidate/mfa_generation_probe.py"
  else
    docker run --pull=never --rm -i --network "$net" --entrypoint python3 "$pythonimg" -B - < "$root/deploy/auth-policy/mfa_native_probe.py"
  fi
fi

if [[ "${4:-}" == --password-reauth || "${4:-}" == --password-reauth-nonce ]]; then
  docker run --pull=never --rm -i --network "$net" -e "TEST_NONCE_REAUTH=$require_nonce" -e "TEST_JWT_SECRET=$jwt" --entrypoint python3 "$pythonimg" -B - < "$root/deploy/auth-policy/mfa-candidate/password_reauth_probe.py"
fi

 OR NOT EXISTS(SELECT 1 FROM auth.users u JOIN auth.sessions s ON s.user_id=u.id
 WHERE u.id=p_user_id AND s.id=p_session_id AND u.email LIKE 'spark-password-fixture-%@example.invalid')
 THEN RAISE EXCEPTION 'Disposable fixture only' USING ERRCODE='42501'; END IF;
 UPDATE auth.sessions SET created_at=now()-interval '25 hours' WHERE id=p_session_id AND user_id=p_user_id;
 UPDATE auth.users SET reauthentication_token=p_hash,reauthentication_sent_at=now() WHERE id=p_user_id;
 RETURN true;
END
$f$;
REVOKE ALL ON FUNCTION public.spark_test_age_password_nonce(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.spark_test_age_password_nonce(uuid,uuid,text) TO service_role;
SQL
fi
# Prove the actual PostgREST hook from the DB role setting, not a mock gateway.
docker run --pull=never -d --name "$rest" --network "$net" --network-alias rest --memory 512m \
  -e "PGRST_DB_URI=postgres://authenticator:$pw@db:5432/postgres" \
  -e PGRST_DB_SCHEMAS=public -e PGRST_DB_ANON_ROLE=anon -e "PGRST_JWT_SECRET=$jwt" \
  "$restimg" >/dev/null
docker run --pull=never --rm -i --network "$net" -e "TEST_JWT_SECRET=$jwt" --entrypoint python3 "$pythonimg" -B - <<'PY'
import json,time,urllib.request,urllib.error,os,base64,hmac,hashlib
def req(host,path,data=None,token=None,method=None):
    hd={"Content-Type":"application/json"}
    if token: hd["Authorization"]="Bearer "+token
    r=urllib.request.Request("http://"+host+path,None if data is None else json.dumps(data).encode(),hd,method=method)
    try:
        with urllib.request.urlopen(r,timeout=8) as h:
            b=h.read()
            return h.status,json.loads(b) if b else {}
    except urllib.error.HTTPError as e:
        try: return e.code,json.load(e)
        except Exception: return e.code,{}
def auth(path,data=None,token=None,method=None): return req("api:9999",path,data,token,method)
def rest(path,data=None,token=None,method=None): return req("rest:3000",path,data,token,method)
for i in range(60):
    try:
        if auth("/health")[0]==200 and rest("/")[0] in (200,401): break
    except Exception: time.sleep(2)
else: raise SystemExit("Service startup failed")
def b64(b): return base64.urlsafe_b64encode(b).rstrip(b"=")
raw=b64(json.dumps({"alg":"HS256","typ":"JWT"}).encode())+b"."+b64(json.dumps({"role":"service_role","aud":"authenticated","exp":int(time.time())+600}).encode())
admin=(raw+b"."+b64(hmac.new(os.environ["TEST_JWT_SECRET"].encode(),raw,hashlib.sha256).digest())).decode()
def signup(email):
    s,d=auth("/signup",{"email":email,"password":"uncommon-session-fixture-25"})
    assert s==200,(s,d.get("code"))
    return login(email)
def login(email):
    s,d=auth("/token?grant_type=password",{"email":email,"password":"uncommon-session-fixture-25"})
    assert s==200,(s,d.get("code"))
    return d
def allowed(d): return rest("/session_probe?select=id",token=d["access_token"])[0]==200
def denied(d): return rest("/session_probe?select=id",token=d["access_token"])[0] in (401,403)
def refresh_denied(d):
    s,_=auth("/token?grant_type=refresh_token",{"refresh_token":d["refresh_token"]})
    return 400<=s<500
email1="spark-session-fixture-one@example.invalid";email2="spark-session-fixture-two@example.invalid"
a=signup(email1); b=login(email1); other=signup(email2)
assert allowed(a) and allowed(b) and allowed(other),"live session denied"
assert auth("/logout?scope=local",token=a["access_token"],method="POST")[0] in (200,204)
assert denied(a) and refresh_denied(a) and allowed(b) and allowed(other),"local logout replay or cross-user change"
uid=b["user"]["id"]
s,d=rest("/rpc/revoke_all_sessions",{"p_user_id":uid},admin)
assert s==200 and d["ok"] and d["revoked_count"]>=1,(s,"native revoke")
assert denied(b) and refresh_denied(b) and allowed(other),"global revoke replay or cross-user change"
c=login(email1); assert allowed(c)
# Simulate the app lifecycle's suspension transaction then native revocation.
assert rest("/profiles",{"user_id":uid,"full_name":"Disposable","account_status":"SUSPENDED","is_active":False},admin,"POST")[0] in (200,201,204)
assert denied(c),"disabled account session accepted"
s,d=rest("/rpc/revoke_all_sessions",{"p_user_id":uid},admin)
assert s==200 and d["ok"]
assert refresh_denied(c),"disabled refresh accepted after revoke"
assert rest("/profiles?user_id=eq."+uid,{"account_status":"ACTIVE","is_active":True},admin,"PATCH")[0] in (200,204)
assert denied(c) and refresh_denied(c) and allowed(other),"reactivation restored stale session"
fresh=login(email1);assert allowed(fresh) and allowed(other)
print("NATIVE_SESSION_REST_PASS")
PY

# Optional independent JWT verification using the same proven isolated native services.
if [[ "${4:-}" == --jwt ]]; then
  docker run --pull=never --rm -i --network "$net" --network-alias jwt-key-sink -e "TEST_JWT_SECRET=$jwt" \
    --entrypoint python3 "$pythonimg" -B - < "$root/deploy/auth-policy/jwt_native_probe.py"
fi

if [[ "${4:-}" == --mfa ]]; then
  if [[ "${SPARK_TEST_MFA_GENERATION:-0}" == 1 ]]; then
    docker run --pull=never --rm -i --network "$net" --entrypoint python3 "$pythonimg" -B - < "$root/deploy/auth-policy/mfa-candidate/mfa_generation_probe.py"
  else
    docker run --pull=never --rm -i --network "$net" --entrypoint python3 "$pythonimg" -B - < "$root/deploy/auth-policy/mfa_native_probe.py"
  fi
fi

if [[ "${4:-}" == --password-reauth ]]; then
  docker run --pull=never --rm -i --network "$net" --entrypoint python3 "$pythonimg" -B - < "$root/deploy/auth-policy/mfa-candidate/password_reauth_probe.py"
fi
