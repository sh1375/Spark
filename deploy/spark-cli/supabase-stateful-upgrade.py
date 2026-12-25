#!/usr/bin/env python3
"""Update the rehearsed Storage and Realtime images while preserving access policies."""

import argparse, json, os, re, socket, stat, subprocess, tempfile, time
from pathlib import Path
ROOT=Path("/opt/spark-supabase")
COMPOSE=ROOT/"docker-compose.yml"
TARGET={"storage":("supabase/storage-api:v1.98.6","supabase/storage-api:v1.112.8"),"realtime":("supabase/realtime:v2.174.6","supabase/realtime:v2.190.20")}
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
def policies():
    sql="""SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies
WHERE (schemaname='storage' AND tablename IN('objects','buckets')) OR (schemaname='realtime' AND tablename='messages') ORDER BY 1,2,3"""
    return call(["docker","exec","supabase-db","psql","-U","supabase_admin","-d","postgres","-XAt","-c",sql])
def storage_rls():
    sql="SELECT COUNT(*)=2 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='storage' AND c.relname IN ('objects','buckets') AND c.relrowsecurity"
    need(call(["docker","exec","supabase-db","psql","-U","supabase_admin","-d","postgres","-XAt","-c",sql]).strip()==b"t","storage RLS not enabled")
def guard_probe():
    # The existing Realtime guard must be running; do not print environment or credentials.
    status=call(["docker","inspect","-f","{{.State.Status}}","spark-realtime-guard"]).strip()
    need(status==b"running","Realtime guard not running")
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
    policy_before=policies()
    need(bool(policy_before.strip()),'no policy metadata returned')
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
        web();storage_rls();guard_probe()
        print("STATEFUL_PREFLIGHT_OK",flush=True)
        if args.check:return
        backup=Path(tempfile.mkdtemp(prefix="spark-supabase-087-stateful-",dir="/root"))
        (backup/"compose.yml").write_bytes(original)
        (backup/"compose.yml").chmod(0o600)
        need((backup/"compose.yml").read_bytes()==original,"backup verification failed")
        # Save only the affected schemas, privately, before rerunning its vendor
        # startup/configuration. Do not copy application records.
        with (backup/"stateful.dump").open("xb") as file:
            r=subprocess.run(["docker","exec","supabase-db","pg_dump","-U","supabase_admin","-Fc","--schema=storage","--schema=realtime","--schema=_realtime","postgres"],
                             cwd=ROOT,stdout=file,stderr=subprocess.PIPE,timeout=120)
        need(r.returncode==0 and (backup/"stateful.dump").stat().st_size>0,"stateful backup failed")
        (backup/"stateful.dump").chmod(0o600)
        with (backup/"stateful.dump").open("rb") as file:
            r=subprocess.run(["docker","exec","-i","supabase-db","pg_restore","-l"],
                             cwd=ROOT,stdin=file,stdout=subprocess.PIPE,stderr=subprocess.PIPE,timeout=40)
        need(r.returncode==0,"stateful archive readability failed")
        try:
            need(COMPOSE.read_bytes()==original,"compose changed after preflight")
            atomic_write(source.encode(),mode)
            compose(["up","-d","--no-deps","--force-recreate","--pull","never",*TARGET],timeout=180)
            health(new_ids);storage_rls();guard_probe();web()
            need(policies()==policy_before,'access policy metadata changed')
            print("STATEFUL_UPGRADE_OK",flush=True)
        except BaseException:
            try:
                atomic_write(original,mode)
                compose(["up","-d","--no-deps","--force-recreate","--pull","never",*TARGET],timeout=180)
                health(old_ids);storage_rls();guard_probe();web()
                need(policies()==policy_before,'access policy metadata changed on rollback')
                print("STATEFUL_ROLLED_BACK",flush=True)
            except BaseException:
                print("STATEFUL_ROLLBACK_REQUIRES_OPERATOR",flush=True)
            raise RuntimeError("stateful upgrade did not complete") from None
    finally:
        candidate.unlink(missing_ok=True)
if __name__=="__main__":
    try: main()
    except Exception as e:
        print("UPGRADE_FAILED",str(e) if isinstance(e,RuntimeError) else type(e).__name__)
        raise SystemExit(1)
