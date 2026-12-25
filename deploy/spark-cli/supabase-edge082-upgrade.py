#!/usr/bin/env python3
"""Reversible upgrade of Edge Runtime and its reviewed compatible router only."""
import argparse, json, os, re, socket, stat, subprocess, tempfile, time
from pathlib import Path
ROOT=Path("/opt/spark-supabase")
COMPOSE=ROOT/"docker-compose.yml"
TARGET={"functions":("supabase/edge-runtime:v1.79.2","supabase/edge-runtime:v1.82.0")}
ROUTER=ROOT/"volumes/functions/main/index.ts"
SOURCE=Path("/opt/spark/deploy/spark-cli/edge-main/index.ts")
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
def atomic_write(data,mode,path=COMPOSE):
    fd,name=tempfile.mkstemp(prefix=".spark-087-",dir=path.parent)
    try:
        with os.fdopen(fd,"wb") as file:
            file.write(data);file.flush();os.fsync(file.fileno())
        os.chmod(name,mode)
        os.replace(name,path)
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
    for route in ("management-dashboard","session-management","chat-attachment-upload"):
        for origin,expected in [("https://shahrmeeting.ir","200"),("https://untrusted.example.invalid","403")]:
            result=call(["curl","-sS","--max-time","15","-X","OPTIONS","-H","Origin: "+origin,
                         "-H","Access-Control-Request-Method: POST","-o","/dev/null","-w","%{http_code}",
                         "https://shahrmeeting.ir/functions/v1/"+route],timeout=20).decode()
            need(result==expected,"Edge CORS probe failed: "+route)
    result=call(["curl","-sS","--max-time","15","-X","POST","-H","Origin: https://shahrmeeting.ir",
                 "-H","Content-Type: application/json","--data","{}","-o","/dev/null","-w","%{http_code}",
                 "https://shahrmeeting.ir/functions/v1/management-dashboard"],timeout=20).decode()
    need(result in ("401","403"),"anonymous dashboard request not denied")
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--check",action="store_true");parser.add_argument("--apply",action="store_true")
    parser.add_argument("--router",required=True,type=Path)
    args=parser.parse_args()
    need(args.check!=args.apply,"choose check or apply")
    need(socket.gethostname()=="shahrbank" and os.geteuid()==0,"Mobinet root only")
    need(COMPOSE.is_file() and not COMPOSE.is_symlink(),"unexpected compose source")
    need("ref=self-hosted/v0.8.5" in (ROOT/".supabase-version").read_text(),"unexpected base release")
    need(ROUTER.is_file() and not ROUTER.is_symlink() and SOURCE.is_file() and args.router.is_file(),"missing reviewed router")
    old_router=ROUTER.read_bytes(); new_router=args.router.read_bytes()
    need(old_router==SOURCE.read_bytes() and old_router!=new_router,"live router differs from reviewed baseline")
    need(ROUTER.stat().st_uid==0,"unexpected router owner")
    router_mode=stat.S_IMODE(ROUTER.stat().st_mode)
    original=COMPOSE.read_bytes()
    source=original.decode()
    mode=stat.S_IMODE(COMPOSE.stat().st_mode)
    need(COMPOSE.stat().st_uid==0,"unexpected compose owner")
    before=render()
    need(render(COMPOSE)==before,"implicit compose overrides differ")
    old_ids={};new_ids={}
    for service,(old,new) in TARGET.items():
        need(before["services"][service]["image"]==old,"unexpected original image: "+service)
        old_ids[service]=inspect_image(old);new_ids[service]=inspect_image(new)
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
        web()
        print("EDGE_UPGRADE_PREFLIGHT_OK",flush=True)
        if args.check:return
        backup=Path(tempfile.mkdtemp(prefix="spark-supabase-087-edge-",dir="/root"))
        (backup/"compose.yml").write_bytes(original)
        (backup/"compose.yml").chmod(0o600)
        (backup/"router.ts").write_bytes(old_router);(backup/"router.ts").chmod(0o600)
        need((backup/"router.ts").read_bytes()==old_router,"router backup verification failed")
        need((backup/"compose.yml").read_bytes()==original,"backup verification failed")
        try:
            need(COMPOSE.read_bytes()==original and ROUTER.read_bytes()==old_router,"files changed after preflight")
            atomic_write(new_router,router_mode,ROUTER)
            atomic_write(source.encode(),mode)
            compose(["up","-d","--no-deps","--force-recreate","--pull","never","functions"],timeout=180)
            health(new_ids);web()
            print("EDGE_UPGRADE_OK",flush=True)
        except BaseException:
            try:
                atomic_write(old_router,router_mode,ROUTER)
                atomic_write(original,mode)
                compose(["up","-d","--no-deps","--force-recreate","--pull","never",*TARGET],timeout=180)
                health(old_ids);web()
                print("EDGE_ROLLED_BACK",flush=True)
            except BaseException:
                print("EDGE_ROLLBACK_REQUIRES_OPERATOR",flush=True)
            raise RuntimeError("Edge upgrade did not complete") from None
    finally:
        candidate.unlink(missing_ok=True)
if __name__=="__main__":
    try: main()
    except Exception as e:
        print("UPGRADE_FAILED",str(e) if isinstance(e,RuntimeError) else type(e).__name__)
        raise SystemExit(1)
