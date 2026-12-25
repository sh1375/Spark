#!/usr/bin/env python3
"""Finalize a customized Supabase 0.8.7 stack without replacing Spark policies."""

import argparse, json, os, re, socket, stat, subprocess, tempfile, time
from pathlib import Path
ROOT=Path("/opt/spark-supabase")
COMPOSE=ROOT/"docker-compose.yml"
TARGET={"studio":"supabase/studio:2026.12.21-sha-0ceff90","auth":"spark-gotrue:2.200.0-policy1","realtime":"supabase/realtime:v2.190.20","storage":"supabase/storage-api:v1.112.8","imgproxy":"ghcr.io/imgproxy/imgproxy:v4.0.25","meta":"supabase/postgres-meta:v1.1.1","functions":"supabase/edge-runtime:v1.82.0","supavisor":"supabase/supavisor:2.10.6"}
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

LDS=ROOT/"volumes/api/envoy/lds.template.yaml"
STAMP=ROOT/".supabase-version"
MANAGER=Path("/etc/spark/manager.conf")
SOURCE=Path("/opt/supabase-source")
REF="self-hosted/v0.8.7"
COMMIT="9a003b4ac08434d9b2cdce9d024ebf3785f653ca"
RESTART=("api-gw","auth","imgproxy")
def write_path(path,data,mode):
    fd,name=tempfile.mkstemp(prefix=".spark-087-",dir=path.parent)
    try:
        with os.fdopen(fd,"wb") as file:
            file.write(data);file.flush();os.fsync(file.fileno())
        os.chmod(name,mode);os.replace(name,path)
    finally:
        if os.path.exists(name):os.unlink(name)
def once(txt,old,new):
    need(txt.count(old)==1,"expected unique template/config anchor: "+old.strip()[:120])
    return txt.replace(old,new,1)
def line_add(txt,anchor,items):
    pat=r"(?m)^([ \t]*)"+re.escape(anchor)+r"([ \t]*)$"
    m=re.findall(pat,txt)
    need(len(m)==1,"missing configuration anchor")
    indent=m[0][0]
    return re.sub(pat,lambda m:m[0]+"\n"+"\n".join(indent+i for i in items),txt,count=1)
def verify_metrics():
    status=call(["curl","-sS","--max-time","10","-o","/dev/null","-w","%{http_code}","https://shahrmeeting.ir/functions/v1/_internal/metrics"]).decode()
    need(status in ("401","403","404"),"metrics endpoint not explicitly denied")
def auth_case():
    # Use a non-secret deliberately-invalid bearer value, not any user token.
    config=render()
    anon=config["services"]["api-gw"]["environment"].get("ANON_KEY")
    need(isinstance(anon,str) and anon,"missing gateway API key")
    import urllib.request,urllib.error
    result=[]
    for scheme in ("Bearer","bearer"):
        req=urllib.request.Request("https://shahrmeeting.ir/auth/v1/user",headers={"apikey":anon,"Authorization":scheme+" invalid-fixture-token"})
        try:
            with urllib.request.urlopen(req,timeout=10) as res:result.append(res.status)
        except urllib.error.HTTPError as error:result.append(error.code)
    need(all(code in (400,401,403) for code in result),"invalid token accepted")
def source_git(*args):
    return call(["git","-C",str(SOURCE),*args],timeout=180).decode().strip()
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--check",action="store_true");parser.add_argument("--apply",action="store_true")
    args=parser.parse_args()
    need(args.check!=args.apply,"choose check or apply")
    need(socket.gethostname()=="shahrbank" and os.geteuid()==0,"Mobinet root only")
    for p in (COMPOSE,LDS,STAMP,MANAGER):
        need(p.is_file() and not p.is_symlink() and p.stat().st_uid==0,"unexpected config path/owner")
    need(source_git("remote","get-url","origin")=="https://github.com/supabase/supabase.git","unexpected source remote")
    need(not source_git("status","--porcelain"),"source checkout has local changes")
    old_head=source_git("rev-parse","HEAD")
    need(source_git("rev-list","-n1",REF)==COMMIT,"official tag hash not verified")
    old={p:p.read_bytes() for p in (COMPOSE,LDS,STAMP,MANAGER)}
    modes={p:stat.S_IMODE(p.stat().st_mode) for p in old}
    need("ref=self-hosted/v0.8.5" in old[STAMP].decode(),"unexpected base runtime stamp")
    before=render()
    need(render(COMPOSE)==before,"implicit compose override differs")
    expected={}
    for service,img in TARGET.items():
        need(before["services"][service]["image"]==img,"unexpected image: "+service)
        expected[service]=inspect_image(img)
        iid,status,healthy=container(service)
        need(iid==expected[service] and status=="running" and healthy=="healthy","service not healthy: "+service)
    for service in RESTART:
        expected[service]=inspect_image(before["services"][service]["image"])
    # Preserve all settings except exact upstream compatibility options.
    compose_src=old[COMPOSE].decode()
    compose_src=line_add(compose_src,"GOTRUE_DB_DRIVER: postgres",["GOTRUE_DB_MAX_POOL_SIZE: 10","GOTRUE_DB_MAX_IDLE_POOL_SIZE: 10","GOTRUE_DB_CONN_MAX_IDLE_TIME: 1s"])
    compose_src=line_add(compose_src,"image: envoyproxy/envoy:v1.39.6",["dns_opt:","  - ndots:1","dns_search: ."])
    compose_src=once(compose_src,"IMGPROXY_USE_ETAG: 'true'",'IMGPROXY_USE_ETAG: "false"')
    compose_src=line_add(compose_src,'IMGPROXY_USE_ETAG: "false"',['IMGPROXY_JPEG_PROGRESSIVE: "true"','IMGPROXY_FORMAT_QUALITY: jpeg=80,avif=62,webp=80','IMGPROXY_MAX_SRC_FILE_SIZE: 52428800','IMGPROXY_MAX_ANIMATION_FRAMES: 150'])
    lds=old[LDS].decode()
    lds=once(lds,'if string.sub(auth_header, 1, 7) ~= "Bearer " then','if string.lower(string.sub(auth_header, 1, 7)) ~= "bearer " then')
    lds=once(lds,'return string.sub(auth_header, 1, 10) ~= "Bearer sb_"','return string.sub(auth_header, 8, 10) ~= "sb_"')
    # Block the internal metrics endpoint explicitly without adding a wildcard CORS origin.
    match=re.search(r"(?m)^([ \t]*)- name: functions-v1-all$",lds)
    need(match is not None,"missing functions route")
    i=match.group(1)
    block="\n".join(i+j for j in ('- name: functions-v1-metrics-blocked','  match:','    path: /functions/v1/_internal/metrics','  direct_response:','    status: 404'))+"\n"
    lds=once(lds,match[0],block+match[0])
    manager=old[MANAGER].decode()
    for key,value in (("SUPABASE_REF",REF),("SUPABASE_COMMIT",COMMIT)):
        manager,n=re.subn(r"(?m)^"+key+r"=.*$",key+"="+value,manager)
        need(n==1,"missing manager pin")
    stamp=once(old[STAMP].decode(),"ref=self-hosted/v0.8.5","ref="+REF)
    fd,name=tempfile.mkstemp(prefix=".spark-087-candidate-",suffix=".yml",dir=ROOT)
    candidate=Path(name)
    try:
        with os.fdopen(fd,"w") as file:file.write(compose_src)
        after=render(candidate)
        # Normalize only the explicitly expected options.
        for service,opts in {"auth":("GOTRUE_DB_MAX_POOL_SIZE","GOTRUE_DB_MAX_IDLE_POOL_SIZE","GOTRUE_DB_CONN_MAX_IDLE_TIME"),"imgproxy":("IMGPROXY_JPEG_PROGRESSIVE","IMGPROXY_FORMAT_QUALITY","IMGPROXY_MAX_SRC_FILE_SIZE","IMGPROXY_MAX_ANIMATION_FRAMES")}.items():
            for opt in opts:
                need(opt not in before["services"][service]["environment"],"existing custom environment option: "+opt)
                need(opt in after["services"][service]["environment"],"candidate environment option missing")
                del after["services"][service]["environment"][opt]
        after["services"]["imgproxy"]["environment"]["IMGPROXY_USE_ETAG"]=before["services"]["imgproxy"]["environment"]["IMGPROXY_USE_ETAG"]
        for key in ("dns_opt","dns_search"):
            need(key not in before["services"]["api-gw"],"existing custom DNS option")
            need(key in after["services"]["api-gw"],"DNS option missing")
            del after["services"]["api-gw"][key]
        need(after==before,"unrelated effective compose settings differ")
        web()
        print("FINALIZE_PREFLIGHT_OK",flush=True)
        if args.check:return
        backup=Path(tempfile.mkdtemp(prefix="spark-supabase-087-finalize-",dir="/root"))
        for path,data in old.items():
            f=backup/path.name
            f.write_bytes(data);f.chmod(0o600)
            need(f.read_bytes()==data,"backup verification failed")
        (backup/"source-head").write_text(old_head+"\n")
        # Validate the modified Envoy using synthetic inputs in an isolated container.
        temp=backup/"candidate-lds.yaml";temp.write_text(lds);temp.chmod(0o600)
        cmd=["docker","run","--rm","--network","none","--entrypoint","/docker-entrypoint.sh"]
        for path,dest in ((ROOT/"volumes/api/envoy/docker-entrypoint.sh","/docker-entrypoint.sh"),(ROOT/"volumes/api/envoy/envoy.yaml","/etc/envoy/envoy.yaml"),(ROOT/"volumes/api/envoy/cds.yaml","/etc/envoy/cds.yaml"),(temp,"/etc/envoy/lds.template.yaml")):
            cmd+=["-v",str(path)+":"+dest+":ro"]
        for key,value in {"DASHBOARD_USERNAME":"fixture","DASHBOARD_PASSWORD":"fixture-strong","ANON_KEY":"anon-fixture","SERVICE_ROLE_KEY":"service-fixture","SUPABASE_PUBLIC_URL":"https://example.invalid"}.items():
            cmd+=["-e",key+"="+value]
        cmd+=[before["services"]["api-gw"]["image"],"--mode","validate"]
        call(cmd,timeout=60)
        print("ENVOY_CONFIG_VALIDATE_OK",flush=True)
        touched=False
        try:
            need(all(p.read_bytes()==d for p,d in old.items()),"config changed after preflight")
            touched=True
            write_path(COMPOSE,compose_src.encode(),modes[COMPOSE])
            write_path(LDS,lds.encode(),modes[LDS])
            compose(["up","-d","--no-deps","--force-recreate","--pull","never",*RESTART],timeout=180)
            health({k:expected[k] for k in RESTART});web();verify_metrics();auth_case()
            source_git("checkout","--detach",REF)
            need(source_git("rev-parse","HEAD")==COMMIT and not source_git("status","--porcelain"),"source checkout verification failed")
            write_path(STAMP,stamp.encode(),modes[STAMP]);write_path(MANAGER,manager.encode(),modes[MANAGER])
            health({k:expected[k] for k in TARGET});web()
            print("SUPABASE_087_FINALIZED",flush=True)
        except BaseException:
            if touched:
                try:
                    for p,d in old.items():write_path(p,d,modes[p])
                    source_git("checkout","--detach",old_head)
                    compose(["up","-d","--no-deps","--force-recreate","--pull","never",*RESTART],timeout=180)
                    health({k:expected[k] for k in RESTART});web()
                    print("FINALIZATION_ROLLED_BACK",flush=True)
                except BaseException:print("FINALIZATION_ROLLBACK_REQUIRES_OPERATOR",flush=True)
            raise RuntimeError("finalization did not complete") from None
    finally:
        candidate.unlink(missing_ok=True)
if __name__=="__main__":
    try:main()
    except Exception as e:
        print("FINALIZE_FAILED",str(e) if isinstance(e,RuntimeError) else type(e).__name__)
        raise SystemExit(1)
