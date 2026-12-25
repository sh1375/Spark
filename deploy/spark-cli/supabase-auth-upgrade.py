#!/usr/bin/env python3
"""Update the tested custom Auth image; preserve existing password and session policy."""

import argparse, json, os, re, socket, stat, subprocess, tempfile, time
from pathlib import Path
ROOT=Path("/opt/spark-supabase")
COMPOSE=ROOT/"docker-compose.yml"
TARGET={"auth":("spark-gotrue:2.198.0-policy1","spark-gotrue:2.200.0-policy1")}
TESTED_IMAGE="sha256:677cc71fd454db0b6a3f7789588e257268e3bc137ddb8aff6e0f20c6cbe63819"
def need(ok,message):
    if not ok: raise RuntimeError(message)
def call(args, timeout=40):
    r=subprocess.run(args,cwd=ROOT,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=timeout)
    need(r.returncode==0,"command failure: "+args[0]+" "+args[1])
    return r.stdout
def compose(args,path=None,timeout=40):
    base=["docker","compose","--project-directory",str(ROOT)]
    if path is not None: base+=["-f",str(path)]
    return call(base+args,timeout)
def render(path=None):
    return json.loads(compose(["config","--format","json"],path))
def inspect_image(ref):
    return call(["docker","image","inspect","-f","{{.Id}}",ref]).decode().strip()
def container(service,path=None):
    cid=compose(["ps","-q",service],path).decode().strip()
    need(re.fullmatch(r"[a-f0-9]{64}",cid),"missing or ambiguous container: "+service)
    d=json.loads(call(["docker","inspect",cid]))[0]
    return d["Image"],d["State"]["Status"],d["State"].get("Health",{}).get("Status")
def atomic_write(data,mode):
    fd,name=tempfile.mkstemp(prefix=".spark-087-",dir=ROOT)
    try:
        with os.fdopen(fd,"wb") as file:
            file.write(data);file.flush();os.fsync(file.fileno())
        os.chmod(name,mode)
        os.replace(name,COMPOSE)
    finally:
        if os.path.exists(name): os.unlink(name)
def health(expected):
    remaining=set(expected)
    deadline=time.monotonic()+120
    while remaining and time.monotonic()<deadline:
        for service in tuple(remaining):
            try:
                iid,status,healthy=container(service)
                if iid==expected[service] and status=="running" and healthy=="healthy":
                    remaining.remove(service);print("SERVICE_HEALTHY",service,flush=True)
            except (RuntimeError,subprocess.TimeoutExpired): pass
        if remaining: time.sleep(2)
    need(not remaining,"health did not confirm: "+",".join(sorted(remaining)))
def web():
    for url,expected in [("https://shahrmeeting.ir/","200"),("https://api.shahrmeeting.ir/","401")]:
        result=call(["curl","-sS","--max-time","10","-o","/dev/null","-w","%{http_code}",url],timeout=15).decode()
        need(result==expected,"public endpoint availability/authorization changed")
def auth_probe():
    code=call(["docker","exec","supabase-auth","wget","-q","--spider","http://127.0.0.1:9999/health"],timeout=20)
def migration_present():
    sql="SELECT COUNT(*) FROM information_schema.columns WHERE table_schema='auth' AND table_name='custom_oauth_providers' AND column_name IN ('client_auth_method','client_assertion_audience')"
    return call(["docker","exec","supabase-db","psql","-U","supabase_admin","-d","postgres","-XAt","-c",sql]).decode().strip()
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--check",action="store_true");parser.add_argument("--apply",action="store_true")
    args=parser.parse_args()
    need(args.check!=args.apply,"choose check or apply")
    need(socket.gethostname()=="shahrbank" and os.geteuid()==0,"Mobinet root only")
    need(COMPOSE.is_file() and not COMPOSE.is_symlink(),"unexpected compose source")
    need("ref=self-hosted/v0.8.5" in (ROOT/".supabase-version").read_text(),"unexpected base release")
    original=COMPOSE.read_bytes()
    source=original.decode()
    mode=stat.S_IMODE(COMPOSE.stat().st_mode)
    need(COMPOSE.stat().st_uid==0,"unexpected compose owner")
    before=render()
    env=before['services']['auth']['environment']
    need(str(env.get('GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD','')).lower()=='true','current-password policy not enabled')
    need(render(COMPOSE)==before,"implicit compose overrides differ")
    old_ids={};new_ids={}
    for service,(old,new) in TARGET.items():
        need(before["services"][service]["image"]==old,"unexpected original image: "+service)
        old_ids[service]=inspect_image(old);new_ids[service]=inspect_image(new)
        need(new_ids[service]==TESTED_IMAGE,'image differs from tested image')
        iid,status,healthy=container(service)
        need(iid==old_ids[service] and status=="running" and healthy=="healthy","unexpected live baseline: "+service)
        # Exact one line, keep formatting and all other settings.
        pattern=r"(?m)^(\s*image:\s*)"+re.escape(old)+r"([ \t]*)$"
        source,count=re.subn(pattern,lambda m:m[1]+new+m[2],source)
        need(count==1,"unexpected compose image declaration: "+service)
    fd,name=tempfile.mkstemp(prefix=".spark-087-candidate-",suffix=".yml",dir=ROOT)
    candidate=Path(name)
    try:
        with os.fdopen(fd,"w") as file: file.write(source)
        after=render(candidate)
        for service,(old,new) in TARGET.items():
            need(after["services"][service]["image"]==new,"candidate wrong image: "+service)
            after["services"][service]["image"]=old
        need(after==before,"unrelated effective compose settings differ")
        web();auth_probe()
        print("AUTH_PREFLIGHT_OK",flush=True)
        if args.check:return
        backup=Path(tempfile.mkdtemp(prefix="spark-supabase-087-auth-",dir="/root"))
        (backup/"compose.yml").write_bytes(original)
        (backup/"compose.yml").chmod(0o600)
        need((backup/"compose.yml").read_bytes()==original,"backup verification failed")
        # Save only the auth schema, privately, before rerunning its vendor
        # startup/configuration. Do not copy application records.
        with (backup/"auth.dump").open("xb") as file:
            r=subprocess.run(["docker","exec","supabase-db","pg_dump","-U","supabase_admin","-Fc","--schema=auth","postgres"],
                             cwd=ROOT,stdout=file,stderr=subprocess.PIPE,timeout=120)
        need(r.returncode==0 and (backup/"auth.dump").stat().st_size>0,"auth backup failed")
        (backup/"auth.dump").chmod(0o600)
        with (backup/"auth.dump").open("rb") as file:
            r=subprocess.run(["docker","exec","-i","supabase-db","pg_restore","-l"],
                             cwd=ROOT,stdin=file,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=40)
        need(r.returncode==0,"auth archive readability failed")
        try:
            need(COMPOSE.read_bytes()==original,"compose changed after preflight")
            atomic_write(source.encode(),mode)
            compose(["up","-d","--no-deps","--force-recreate","--pull","never","auth"],timeout=180)
            health(new_ids);auth_probe();web()
            need(migration_present()=='2','expected additive auth migration absent')
            print("AUTH_UPGRADE_OK",flush=True)
        except BaseException:
            try:
                atomic_write(original,mode)
                compose(["up","-d","--no-deps","--force-recreate","--pull","never",*TARGET],timeout=180)
                health(old_ids);auth_probe();web()
                print("AUTH_ROLLED_BACK",flush=True)
            except BaseException:
                print("AUTH_ROLLBACK_REQUIRES_OPERATOR",flush=True)
            raise RuntimeError("auth upgrade did not complete") from None
    finally:
        candidate.unlink(missing_ok=True)
if __name__=="__main__":
    try: main()
    except Exception as e:
        print("UPGRADE_FAILED",str(e) if isinstance(e,RuntimeError) else type(e).__name__)
        raise SystemExit(1)
