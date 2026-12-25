#!/usr/bin/env python3
"""Operator-approved Studio username rotation. Preserves its existing password."""
import argparse, base64, grp, http.client, json, os, re, secrets, shutil, socket, ssl
import subprocess, tempfile, time
from pathlib import Path

ROOT = Path("/opt/spark-supabase")
ENV = ROOT / ".env"
NGINX = Path("/etc/nginx/sites-available/spark")
HT = Path("/etc/nginx/.spark-studio.htpasswd")
STORE = Path("/etc/spark-manager/secrets/database.env")
DEFAULT = {"supabase","admin","administrator","root","postgres","studio","dashboard","user","default"}
GATEWAY = "supabase-envoy"
SERVICE = "api-gw"

def need(ok, message):
    if not ok:
        raise RuntimeError(message)

def run(args, cwd=None):
    result = subprocess.run(args, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    need(result.returncode == 0, "command failed: " + args[0] + " " + args[1])
    return result.stdout

def value(content, key):
    lines = [line.split("=", 1)[1] for line in content.splitlines()
             if "=" in line and line.split("=", 1)[0].strip() == key]
    need(len(lines) == 1, "missing or ambiguous " + key)
    return lines[0].strip().strip('"').strip("'")

def replace_name(content, old, new):
    need(value(content, "DASHBOARD_USERNAME") == old, "username mismatch")
    expr = r"(?m)^[ \t]*DASHBOARD_USERNAME[^\r\n]*=[^\r\n]*$"
    revised, count = re.subn(expr, lambda _: "DASHBOARD_USERNAME=" + new, content)
    need(count == 1, "ambiguous username entry")
    return revised

def atomic_write(path, data, mode_from=None):
    st = (mode_from or path).stat()
    fd, name = tempfile.mkstemp(prefix=".spark-studio-rotate-", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(name, st.st_mode & 0o777)
        os.chown(name, st.st_uid, st.st_gid)
        os.replace(name, path)
    except BaseException:
        if os.path.exists(name): os.unlink(name)
        raise

def basic(username, password):
    return "Basic " + base64.b64encode((username + ":" + password).encode()).decode()

def gateway_details():
    d = json.loads(run(["docker","inspect",GATEWAY]))[0]
    need(d["Config"]["Labels"].get("com.docker.compose.service") == SERVICE, "unexpected gateway")
    return d

class LocalTLS(http.client.HTTPSConnection):
    def connect(self):
        raw = socket.create_connection(("127.0.0.1",443), self.timeout)
        self.sock = ssl.create_default_context().wrap_socket(raw, server_hostname=self.host)

def status(where, authorization=None, host=None):
    c = (LocalTLS(host, 443, timeout=7) if where=="nginx"
         else http.client.HTTPConnection("127.0.0.1",8000,timeout=7))
    headers = {"Host": host or "127.0.0.1:8000"}
    if authorization: headers["Authorization"] = authorization
    try:
        c.request("GET", "/", headers=headers)
        return c.getresponse().status
    finally:
        c.close()

def accepted(code): return 200 <= code < 400
def denied(code): return code in (401,403)

def check_gateway(correct, previous=None, wait=1):
    for _ in range(wait):
        try:
            if accepted(status("gateway",correct)) and denied(status("gateway")) and (
                previous is None or denied(status("gateway",previous))
            ): return
        except (OSError,http.client.HTTPException):
            pass
        time.sleep(1)
    raise RuntimeError("local gateway credential boundary did not confirm")

def reload_nginx():
    run(["nginx","-t"])
    run(["systemctl","reload","nginx"])

def recreate_gateway():
    run(["docker","compose","up","-d","--force-recreate","--no-deps","--pull","never",SERVICE],cwd=ROOT)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--rebuild-missing-htpasswd", action="store_true")
    args=parser.parse_args()
    need(args.check != args.apply, "choose --check or --apply")
    need(os.geteuid()==0, "root only")
    for p in (ENV,NGINX):
        need(p.is_file() and not p.is_symlink(), "required regular credential/config file missing")
    env=ENV.read_text()
    old=value(env,"DASHBOARD_USERNAME")
    password=value(env,"DASHBOARD_PASSWORD")
    need(old.lower() in DEFAULT and bool(password),"expected legacy default username")
    d=gateway_details()
    current=dict(item.split("=",1) for item in d["Config"]["Env"] if "=" in item)
    need(current.get("DASHBOARD_USERNAME")==old and current.get("DASHBOARD_PASSWORD")==password,
         "running gateway does not match the stored credentials")
    source=NGINX.read_text()
    old_basic=basic(old,password)
    auth_pattern=r'proxy_set_header Authorization "Basic [A-Za-z0-9+/=]+";'
    candidates=re.findall(auth_pattern,source)
    need(len(candidates)==2 and len(set(candidates))==1 and source.count('auth_basic "Spark Studio";')==2,
         "unexpected Studio nginx topology")
    old_directive=candidates[0]
    print("PRIOR_UPSTREAM_AUTH_MATCHES_RUNTIME",old_directive=='proxy_set_header Authorization "'+old_basic+'";',flush=True)
    need(args.rebuild_missing_htpasswd, "explicit missing-file rebuild mode required")
    need(not os.path.lexists(HT), "credential file is no longer missing")
    need(source.count("auth_basic_user_file "+str(HT)+";")==2,"unexpected credential file references")
    hosts=set()
    for block in re.split(r"(?m)^\s*server\s*\{",source):
        if 'auth_basic "Spark Studio";' not in block or not re.search(r"(?m)^\s*listen\s+[^;]*\b443\b[^;]*\bssl\b",block):
            continue
        match=re.search(r"(?m)^\s*server_name\s+([^;]+);",block)
        need(match is not None, "Studio TLS hostname missing")
        hosts.update(match.group(1).split())
    need(len(hosts)==1 and all(re.fullmatch(r"[a-zA-Z0-9.-]+",h) for h in hosts),"unexpected Studio hostname")
    host=next(iter(hosts))
    store_content=None
    if STORE.exists():
        need(STORE.is_file() and not STORE.is_symlink(),"unexpected separate secret store")
        store_content=STORE.read_text()
        need(value(store_content,"DASHBOARD_USERNAME")==old and value(store_content,"DASHBOARD_PASSWORD")==password,
             "separate secret store is inconsistent")
    check_gateway(old_basic)
    prior_old=status("nginx",old_basic,host)
    prior_anonymous=status("nginx",host=host)
    print("PRIOR_STUDIO_HTTP_STATUS",prior_old,prior_anonymous,flush=True)
    need(prior_old in (401,403,500,503) and prior_anonymous in (401,403,500,503),
         "existing Studio is not confirmed closed")
    print("STUDIO_PREFLIGHT_OK", flush=True)
    if args.check: return
    new="studio-"+secrets.token_hex(8)
    new_basic=basic(new,password)
    new_env=replace_name(env,old,new)
    closed=source.replace(old_directive,"return 503;")
    # Keep the HTTP Studio route closed; clients must use its validated HTTPS endpoint.
    blocks=re.split(r"(?m)(^\s*server\s*\{)",source)
    count_tls=count_http=0
    for i,block in enumerate(blocks):
        if old_directive not in block: continue
        need(block.count(old_directive)==1 and block.count('auth_basic "Spark Studio";')==1 and block.count("auth_basic_user_file "+str(HT)+";")==1,"unexpected Studio route")
        if re.search(r"(?m)^\s*listen\s+[^;]*\b443\b[^;]*\bssl\b",block):
            blocks[i]=block.replace(old_directive,'proxy_set_header Authorization "'+new_basic+'";')
            count_tls+=1
        else:
            blocks[i]=block.replace(old_directive,"return 308 https://"+host+"$request_uri;")
            count_http+=1
    need(count_tls==1 and count_http==1,"unexpected HTTP/TLS Studio routes")
    new_config="".join(blocks)
    need(0<len(password.encode())<=72 and "\n" not in password and "\r" not in password,"existing password cannot be represented safely by bcrypt")
    need(shutil.which("htpasswd") is not None, "official htpasswd utility required")
    hashed=subprocess.run(["htpasswd","-n","-i","-B","-C","12",new],
                          input=(password+"\n").encode(),stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=False)
    need(hashed.returncode==0 and re.fullmatch(re.escape(new)+r":\$2[aby]\$12\$[./A-Za-z0-9]{53}",hashed.stdout.decode().rstrip("\n")),
         "bcrypt credential generation failed")
    new_ht=hashed.stdout.rstrip(b"\n")+b"\n"
    need(not os.path.lexists(HT),"credential file unexpectedly appeared")
    os.umask(0o077)
    backup=Path(tempfile.mkdtemp(prefix="spark-studio-rotation-",dir="/root"))
    orig={ENV:"runtime.env",NGINX:"nginx.conf"}
    if store_content is not None: orig[STORE]="database.env"
    for path,name in orig.items():
        dest=backup/name
        shutil.copy2(path,dest)
        dest.chmod(0o600)
        need(dest.read_bytes()==path.read_bytes(),"backup verification failed")
    # Keep only Studio root routes unavailable while the shared gateway changes.
    gateway_changed=False
    ht_created=False
    stage="close-studio"
    try:
        atomic_write(NGINX,closed.encode())
        reload_nginx()
        stage="update-runtime-username"
        atomic_write(ENV,new_env.encode())
        if store_content is not None: atomic_write(STORE,replace_name(store_content,old,new).encode())
        gateway_changed=True
        stage="recreate-gateway"
        recreate_gateway()
        stage="verify-gateway"
        check_gateway(new_basic,old_basic,wait=25)
        print("GATEWAY_ROTATION_OK",flush=True)
        stage="install-bcrypt-file"
        fd, tmp=tempfile.mkstemp(prefix=".spark-studio-new-", dir=HT.parent)
        try:
            with os.fdopen(fd,"wb") as handle:
                handle.write(new_ht)
                handle.flush()
                os.fsync(handle.fileno())
            os.chmod(tmp,0o640)
            os.chown(tmp,0,grp.getgrnam("www-data").gr_gid)
            os.link(tmp,HT)
            ht_created=True
        finally:
            os.unlink(tmp)
        stage="reload-studio-nginx"
        atomic_write(NGINX,new_config.encode())
        reload_nginx()
        stage="verify-studio-nginx"
        verified=False
        for _ in range(10):
            try:
                codes=(status("nginx",new_basic,host),status("nginx",old_basic,host),status("nginx",host=host))
                print("STUDIO_TLS_STATUS",*codes,flush=True)
                if accepted(codes[0]) and denied(codes[1]) and denied(codes[2]):
                    verified=True
                    break
            except (OSError,http.client.HTTPException):
                pass
            time.sleep(1)
        need(verified,"new Studio TLS credential boundary not confirmed")
        (backup/"new-username").write_text(new+"\n")
        print("STUDIO_ROTATION_OK",new,flush=True)
    except BaseException as exc:
        print("STUDIO_FAILURE_STAGE",stage,type(exc).__name__,str(exc) if isinstance(exc,RuntimeError) else "",flush=True)
        try:
            atomic_write(NGINX,closed.encode())
            reload_nginx()
            if ht_created: HT.unlink()
            for path in (ENV,STORE):
                if path in orig: atomic_write(path,(backup/orig[path]).read_bytes())
            if gateway_changed: recreate_gateway()
            check_gateway(old_basic,wait=25)
            atomic_write(NGINX,(backup/orig[NGINX]).read_bytes())
            reload_nginx()
            need(status("nginx",old_basic,host) in (401,403,500,503) and status("nginx",host=host) in (401,403,500,503), "rollback TLS boundary unconfirmed")
            print("STUDIO_ROTATION_ROLLED_BACK",flush=True)
        except BaseException:
            try:
                atomic_write(NGINX,closed.encode())
                reload_nginx()
            except BaseException:
                pass
            print("STUDIO_ROTATION_BLOCKED_KEEP_CLOSED",flush=True)
        raise RuntimeError("Studio rotation did not complete") from None

if __name__=="__main__":
    try: main()
    except Exception as exc:
        # Never echo HTTP headers, environment, config content or command output.
        print("STUDIO_OPERATION_FAILED:", str(exc) if isinstance(exc,RuntimeError) else type(exc).__name__)
        raise SystemExit(1)
