#!/usr/bin/env python3
"""Stage a native Auth cutover without changing live config, DB or containers."""
import argparse, copy, hashlib, json, os, re, secrets, shutil, subprocess
from pathlib import Path
import yaml

p=argparse.ArgumentParser()
p.add_argument("--source", type=Path, required=True)
p.add_argument("--stage", type=Path, required=True)
p.add_argument("--root", type=Path, required=True)
p.add_argument("--app-domain", required=True)
p.add_argument("--auth-domain", required=True)
p.add_argument("--image", required=True)
p.add_argument("--image-id", required=True)
p.add_argument("--client", default="spark-browser")
p.add_argument("--nginx-dir", type=Path, default=Path("/etc/nginx/sites-available"))
p.add_argument("--web-root", default="/var/www/spark")
p.add_argument("--acme-root", default="/var/www/acme")
a=p.parse_args()
os.umask(0o077)
def fail(msg): raise SystemExit(msg)
for h in (a.app_domain,a.auth_domain):
    if not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?",h) or ".." in h: fail("Invalid host")
if a.app_domain==a.auth_domain or not re.fullmatch(r"[A-Za-z0-9._-]{1,128}",a.client): fail("Invalid origin or client")
if not re.fullmatch(r"sha256:[0-9a-f]{64}",a.image_id): fail("Require exact image ID")
s=a.source.resolve(); r=a.root.resolve(); st=a.stage.resolve()
if not st.is_dir() or st.stat().st_mode & 0o077: fail("Require private existing staging directory")
if r==st or r in st.parents or s==st: fail("Stage must be separate from live and source")
dest=st/"native-candidate"
dest.mkdir(mode=0o700)
app="https://"+a.app_domain; auth="https://"+a.auth_domain
origins=app+","+auth
try:
    img=subprocess.check_output(["docker","image","inspect","-f","{{.Id}}",a.image],text=True).strip()
except subprocess.CalledProcessError: fail("Image not present")
if img!=a.image_id: fail("Image identity differs")
def write(path,data,mode=0o600):
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,mode)
    with os.fdopen(fd,"w") as f: f.write(data)
def run_config(path,env):
    process=subprocess.run(["docker","compose","--project-directory",str(r),"--env-file",str(env),"-f",str(path),"config","--format","json"],cwd=r,capture_output=True)
    if process.returncode: fail("Compose render failed; inspect privately without printing environment")
    return json.loads(process.stdout)
live=r/"docker-compose.yml"; env=r/".env"
before=run_config(live,env)
raw=env.read_text()
if re.search(r"(?m)^\s*SPARK_NATIVE_PASSWORD_CODE_",raw): fail("Existing native config requires explicit review")
key=secrets.token_urlsafe(32)
nextenv=dest/"env.next"
write(nextenv,raw.rstrip()+"\nSPARK_NATIVE_PASSWORD_CODE_KEY="+key+"\n")
data=yaml.safe_load(live.read_text())
settings={"SPARK_NATIVE_PASSWORD_CODE_ENABLED":"true","SPARK_NATIVE_PASSWORD_CODE_CLIENT":a.client,
          "SPARK_NATIVE_PASSWORD_CODE_REDIRECT":app+"/auth/callback",
          "SPARK_NATIVE_PASSWORD_CODE_KEY":"${SPARK_NATIVE_PASSWORD_CODE_KEY:?Native code key required}"}
edge={**settings,"SPARK_NATIVE_PASSWORD_CODE_AUTH_ORIGIN":auth,
      "SPARK_ALLOWED_ORIGINS":origins,"PHONE_LOGIN_ALLOWED_ORIGINS":origins}
for name,values in (("auth",settings),("functions",edge)):
    block=data["services"][name]
    if not isinstance(block.get("environment"),dict): fail("Unexpected Compose environment format")
    if any(k.startswith("SPARK_NATIVE_PASSWORD_CODE_") for k in block["environment"]): fail("Existing native service config")
    block["environment"].update(values)
data["services"]["auth"]["image"]=a.image
data["services"]["auth"]["pull_policy"]="never"
nextcompose=dest/"compose.next.yml"
write(nextcompose,yaml.safe_dump(data,sort_keys=False,default_flow_style=False))
after=run_config(nextcompose,nextenv)
for name,values in (("auth",settings),("functions",edge)):
    effective=after["services"][name]["environment"]
    for k,v in values.items():
        if effective.get(k)!=(key if k=="SPARK_NATIVE_PASSWORD_CODE_KEY" else v): fail("Native settings not effective")
    for k in values:
        before["services"][name]["environment"].pop(k,None)
        effective.pop(k,None)
if after["services"]["auth"]["image"]!=a.image or after["services"]["auth"].get("pull_policy")!="never": fail("Image not pinned")
for cfg in (before,after):
    for k in ("image","pull_policy"): cfg["services"]["auth"].pop(k,None)
if before!=after: fail("Unrelated effective Compose configuration changed")
print("COMPOSE_CANDIDATE_PASS")
# Complete immutable app and router stage.
if not (s/"dist/index.html").is_file(): fail("Build absent")
shutil.copytree(s/"dist",dest/"frontend.next")
functions=r/"volumes/functions"
oldorigins=(functions/"main/browser-origins").read_text().strip()
if oldorigins!=app: fail("Unexpected live origin allowlist")
shutil.copytree(s/"supabase/functions",dest/"functions.next")
newfunc=dest/"functions.next"
if (functions/"deno.jsonc").is_file(): shutil.copy2(functions/"deno.jsonc",newfunc/"deno.jsonc")
(newfunc/"main").mkdir(exist_ok=True)
shutil.copy2(s/"deploy/spark-cli/edge-main/index.ts",newfunc/"main/index.ts")
write(newfunc/"main/browser-origins",origins+"\n",0o644)
if not (newfunc/"password-login/index.ts").is_file(): fail("Missing password gateway")
# Confirm the secret is not present in the browser artifacts.
for f in (dest/"frontend.next").rglob("*"):
    if f.is_file() and key.encode() in f.read_bytes(): fail("Native key appeared in frontend")
print("APP_CANDIDATE_PASS")
# Deny normalized routes even when a wider ^~ /auth/v1/ location exists.
deny='    if ($uri ~* "^/auth/v1/(spark/native-password|oauth)(/|$)") { return 404; }\n'
def render_ingress(text, callback=False):
    chunks=re.split(r"(?m)^server\s*\{\s*\n",text)
    if len(chunks)<2: fail("No top-level server blocks")
    hits=0
    for i,chunk in enumerate(chunks[1:],1):
        if callback and re.search(r"(?m)^\s*server_name\s+"+re.escape(a.app_domain)+r"(?:\s|;)",chunk) and re.search(r"(?m)^\s*listen\s+443\s+ssl",chunk):
            if "location = /auth/callback" in chunk: fail("Existing callback requires review")
            # Standard generator uses exactly four spaces for server directives.
            headers=[line.strip() for line in chunk.splitlines()
                     if re.match(r"^    add_header\s+",line)
                     and not re.match(r"^    add_header\s+(Cache-Control|Referrer-Policy)\b",line,re.I)]
            if not any("Strict-Transport-Security" in x for x in headers) or not any("Content-Security-Policy" in x for x in headers): fail("Cannot preserve inherited security headers")
            insert="    location = /auth/callback {\n        try_files /index.html =404;\n        add_header Cache-Control no-store always;\n        add_header Referrer-Policy no-referrer always;\n"
            insert+="".join("        "+h+"\n" for h in headers)+"    }\n"
            chunk=insert+chunk; hits+=1
        chunks[i]=deny+chunk
    if callback and hits!=1: fail("Expected one HTTPS app server")
    return chunks[0]+"".join("server {\n"+c for c in chunks[1:])
ng=a.nginx_dir.resolve()
write(dest/"nginx.spark.next",render_ingress((ng/"spark").read_text(),True))
write(dest/"nginx.admin.next",render_ingress((ng/"spark-supabase-admin").read_text()))
example=(s/"deploy/auth-policy/native-code-candidate/auth-origin.nginx.example.conf").read_text()
example=example.split("# In EVERY externally reachable")[0]
example=example.replace("AUTH_ORIGIN_HOST",a.auth_domain).replace("AUTH_CERT_CHAIN","/etc/letsencrypt/live/"+a.auth_domain+"/fullchain.pem").replace("AUTH_CERT_KEY","/etc/letsencrypt/live/"+a.auth_domain+"/privkey.pem").replace("root /var/www/spark;","root "+a.web_root+";")
example=example.replace("    root "+a.web_root+";","    ssl_protocols TLSv1.2 TLSv1.3;\n    root "+a.web_root+";")
example=example.replace("        proxy_set_header X-Real-IP $remote_addr;","        proxy_set_header X-Real-IP $remote_addr;\n        proxy_set_header X-Spark-Client-IP $remote_addr;\n        proxy_set_header X-Spark-Client-IP-Source nginx-v2;\n        proxy_set_header X-Forwarded-Host $host;")
http="server {\n    listen 80;\n    server_name "+a.auth_domain+";\n    location ^~ /.well-known/acme-challenge/ { root "+a.acme_root+"; }\n    location / { return 308 https://"+a.auth_domain+"$request_uri; }\n}\n"
write(dest/"nginx.auth.next",http+example)
print("NGINX_CANDIDATE_WRITTEN")
print("STAGED_ONLY_NO_LIVE_MUTATION")
