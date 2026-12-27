#!/usr/bin/env bash
# Synthetic PostgreSQL TLS fixture; no real records, secret files or networks.
set -euo pipefail
umask 077
root="$(cd "$(dirname "$0")/../.." && pwd)"
tmp="$(mktemp -d)"
name="spark-scoped-db-$$"
net="spark-scoped-net-$$"
cleanup(){ docker rm -f -v "$name" >/dev/null 2>&1 || true; docker network rm "$net" >/dev/null 2>&1 || true; if [[ -d "$tmp" && "$tmp" == /tmp/* ]];then sudo rm -rf -- "$tmp";fi; }
trap cleanup EXIT
mkdir -m 755 "$tmp/tls" "$tmp/code" "$tmp/cache"
python3 "$root/deploy/security/internal_pki.py" init-ca "$tmp/ca"
python3 "$root/deploy/security/internal_pki.py" csr "$tmp/csr" --name spark-db --dns db
python3 "$root/deploy/security/internal_pki.py" issue "$tmp/ca" "$tmp/csr/service.csr" "$tmp/issued" --purpose server --days 1 --dns db
python3 "$root/deploy/security/internal_pki.py" init-ca "$tmp/wrong-ca"
install -m 644 "$tmp/issued/service.crt" "$tmp/tls/server.crt"
sudo install -o root -g 999 -m 640 "$tmp/csr/service.key" "$tmp/tls/server.key"
install -m 644 "$tmp/ca/ca.crt" "$tmp/code/ca.crt"
install -m 644 "$tmp/wrong-ca/ca.crt" "$tmp/code/wrong-ca.crt"
cp "$root/supabase/functions/_shared/scopedAuthDb.ts" "$tmp/code/scopedAuthDb.ts"
chmod 644 "$tmp/code/scopedAuthDb.ts"
cat > "$tmp/code/probe.ts" <<'TS'
import {authDbConnection} from "./scopedAuthDb.ts";
const correct=await Deno.readTextFile("/fixture/ca.crt");
const wrong=await Deno.readTextFile("/fixture/wrong-ca.crt");
const encode=(value:string)=>btoa(value);
Deno.env.set("SPARK_SCOPED_DB_REQUIRED","true");
Deno.env.set("SPARK_SCOPED_DB_HOST","db");
Deno.env.set("SPARK_SCOPED_DB_CA_B64",encode(correct));
const good="postgres://spark_password_gateway:synthetic-only@db:5432/postgres";
let refused=false;
try {authDbConnection(good+"?sslmode=disable","spark_password_gateway");}catch{refused=true;}
if(!refused)throw Error("SSL downgrade URL accepted");
const connection=authDbConnection(good,"spark_password_gateway");
if(!connection.db)throw Error("scoped DB missing");
try {
 const rows=await connection.db`select current_user as role,(select ssl from pg_stat_ssl where pid=pg_backend_pid()) as tls`;
 if(rows[0]?.role!=="spark_password_gateway"||rows[0]?.tls!==true)throw Error("scoped TLS role not verified");
}finally{await connection.db.end({timeout:1});}
for(const [host,ca] of [["db",wrong],["wrong-db",correct]]){
 Deno.env.set("SPARK_SCOPED_DB_HOST",host);Deno.env.set("SPARK_SCOPED_DB_CA_B64",encode(ca));
 const bad=authDbConnection("postgres://spark_password_gateway:synthetic-only@"+host+":5432/postgres","spark_password_gateway");
 if(!bad.db)throw Error("unexpected null");
 let rejected=false;
 try{await bad.db`select 1`;}catch{rejected=true;}finally{await bad.db.end({timeout:1});}
 if(!rejected)throw Error("Invalid TLS peer accepted");
}
console.log("SCOPED_DB_TLS_AUTHENTICATION_PASS");
TS
chmod 644 "$tmp/code/probe.ts"
cat >"$tmp/tls/pg_hba.conf" <<'HBA'
local all all trust
hostssl all all 0.0.0.0/0 scram-sha-256
hostssl all all ::/0 scram-sha-256
host all all 0.0.0.0/0 reject
host all all ::/0 reject
HBA
chmod 644 "$tmp/tls/pg_hba.conf"
# Cache only the public pinned library without attaching that container to the
# synthetic DB or passing any credential. The probe network itself is internal.
docker run --rm --user 0:0 -e DENO_DIR=/cache -v "$tmp/cache:/cache" -v "$tmp/code:/fixture:ro" --entrypoint deno denoland/deno:2.9.10 cache --node-modules-dir=none /fixture/probe.ts
docker network create --internal "$net" >/dev/null
docker run -d --name "$name" --network "$net" --network-alias db --network-alias wrong-db -e POSTGRES_PASSWORD=fixture-admin-only \
 -v "$tmp/tls:/tls:ro" postgres:17 -c ssl=on -c ssl_cert_file=/tls/server.crt -c ssl_key_file=/tls/server.key -c ssl_min_protocol_version=TLSv1.2 -c hba_file=/tls/pg_hba.conf
for attempt in $(seq 1 60);do if docker exec "$name" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1;then break;fi;sleep 1;done
docker exec "$name" psql -U postgres -v ON_ERROR_STOP=1 -c "create role spark_password_gateway login noinherit nosuperuser nobypassrls password 'synthetic-only';"
docker run --rm --network "$net" --user 0:0 -e DENO_DIR=/cache -v "$tmp/cache:/cache" -v "$tmp/code:/fixture:ro" --entrypoint deno denoland/deno:2.9.10 run --cached-only --node-modules-dir=none --allow-env --allow-read=/fixture --allow-net=db:5432,wrong-db:5432 /fixture/probe.ts
