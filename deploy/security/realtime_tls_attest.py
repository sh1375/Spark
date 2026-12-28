#!/usr/bin/env python3
"""Host-only Realtime namespace guard. Never restarts containers.

Run as root, after starting only the reviewed TLS namespace owner. No container
gets NET_ADMIN. Keep the nsfs bind mount pinned while its attestation exists:
an unmounted, stale namespace identifier must never authorize a new process.
"""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

ROOT=Path("/run/spark/realtime-tls")
TABLE="spark_realtime_guard"
RULES="""table inet spark_realtime_guard {
  chain input {
    type filter hook input priority -50; policy drop;
    iifname "lo" accept
    tcp dport 4000 drop
    ip6 hoplimit 255 icmpv6 type { nd-neighbor-solicit, nd-neighbor-advert } accept
    ct state established,related accept
    tcp dport 5444 accept
  }
}
"""
def require(value):
    if not value:
        raise ValueError("Realtime namespace guard precondition failed")

def run(args, *, data=None, fds=()):
    return subprocess.run(args,input=data,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                          text=True,check=True,pass_fds=fds).stdout

def docker_field(container,fmt):
    return run(["docker","inspect","--type","container","--format",fmt,container]).strip()

def checked_directory(p,mode):
    if not p.exists():
        p.mkdir(mode=mode)
    st=p.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode & 0o022)
    return p

def owner_state(owner,project):
    require(docker_field(owner,"{{.Id}}")==owner)
    require(docker_field(owner,'{{index .Config.Labels "com.docker.compose.project"}}')==project)
    require(docker_field(owner,'{{index .Config.Labels "com.docker.compose.service"}}')=="realtime-tls")
    require(docker_field(owner,"{{.Config.Image}}")=="envoyproxy/envoy:v1.39.6")
    require(bool(re.fullmatch(r"[1-9][0-9]*:[1-9][0-9]*",docker_field(owner,"{{.Config.User}}"))))
    state=json.loads(docker_field(owner,"{{json .State}}"))
    h=json.loads(docker_field(owner,"{{json .HostConfig}}"))
    require(state.get("Running") is True and isinstance(state.get("Pid"),int) and state["Pid"]>1)
    require(h.get("Privileged") is False and h.get("ReadonlyRootfs") is True)
    require("ALL" in (h.get("CapDrop") or []) and not h.get("CapAdd"))
    require(any(x in ("no-new-privileges:true","no-new-privileges") for x in h.get("SecurityOpt",[])))
    require(json.loads(docker_field(owner,"{{json .Config.Entrypoint}}"))==["envoy"])
    require(json.loads(docker_field(owner,"{{json .Config.Cmd}}"))==["-c","/etc/envoy/realtime-tls.yaml","--log-level","warning"])
    require(h.get("RestartPolicy",{}).get("Name") in ("no",""))
    require(h.get("NetworkMode") not in ("host","none") and not str(h.get("NetworkMode")).startswith(("container:","service:")))
    require(not h.get("PortBindings"))
    return state["Pid"]

def nft(pin,*args,data=None):
    return run(["nsenter","--net="+str(pin),"--","nft",*args],data=data)

def verify_nft(pin):
    data=json.loads(nft(pin,"-j","list","table","inet",TABLE))["nftables"]
    tables=[x["table"] for x in data if "table" in x]
    chains=[x["chain"] for x in data if "chain" in x]
    rules=[x["rule"] for x in data if "rule" in x]
    require(len(tables)==1 and tables[0].get("family")=="inet" and tables[0].get("name")==TABLE)
    require(len(chains)==1)
    chain=chains[0]
    require((chain.get("family"),chain.get("table"),chain.get("name"),chain.get("type"),
             chain.get("hook"),chain.get("prio"),chain.get("policy"))==
            ("inet",TABLE,"input","filter","input",-50,"drop"))
    require(len(rules)==5 and all((r.get("family"),r.get("table"),r.get("chain"))==
                                 ("inet",TABLE,"input") for r in rules))
    exprs=[r["expr"] for r in rules]
    def match(left,right,action):
        return [{"match":{"op":"==","left":left,"right":right}},{action:None}]
    def port(n,action):
        return match({"payload":{"protocol":"tcp","field":"dport"}},n,action)
    require(exprs[0]==match({"meta":{"key":"iifname"}},"lo","accept"))
    require(exprs[1]==port(4000,"drop") and exprs[4]==port(5444,"accept"))
    # On-link NDP is required for outbound IPv6 DB connections. Authorize only
    # these two control-plane types at the protocol-required hop limit 255.
    ndp=exprs[2]
    require(len(ndp)==3 and ndp[2]=={"accept":None})
    require(ndp[0]=={"match":{"op":"==","left":{"payload":{"protocol":"ip6","field":"hoplimit"}},"right":255}})
    icmp=ndp[1].get("match",{})
    require(icmp.get("left")=={"payload":{"protocol":"icmpv6","field":"type"}} and icmp.get("op") in ("in","=="))
    types=icmp.get("right")
    if isinstance(types,dict):types=types.get("set")
    require(isinstance(types,list) and set(types) in ({135,136},{"nd-neighbor-solicit","nd-neighbor-advert"}))
    require(len(exprs[3])==2 and exprs[3][1]=={"accept":None})
    ct=exprs[3][0].get("match",{})
    require(ct.get("left")=={"ct":{"key":"state"}} and ct.get("op") in ("in","=="))
    right=ct.get("right")
    if isinstance(right,dict):right=right.get("set")
    require(isinstance(right,list) and set(right)=={"established","related"})

def attest(owner,project):
    require(os.geteuid()==0 and re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,62}",project)
            and re.fullmatch(r"[a-f0-9]{64}",owner))
    checked_directory(Path("/run"),0o755)
    checked_directory(ROOT.parent,0o755);checked_directory(ROOT,0o700)
    work=checked_directory(ROOT/project,0o700)
    pins=checked_directory(work/"pins",0o700)
    att=checked_directory(work/"attestation",0o755)
    # systemd deliberately uses UMask=0077. Only the read-only, nonsecret
    # attestation directory must be traversable by the native non-root user;
    # the private parent, lock, pins and firewall authority remain root-only.
    os.chmod(att,0o755)
    lockfd=os.open(work/"lock",os.O_CREAT|os.O_NOFOLLOW|os.O_RDWR,0o600)
    with os.fdopen(lockfd,"r+") as lock:
        require(os.fstat(lock.fileno()).st_uid==0 and stat.S_ISREG(os.fstat(lock.fileno()).st_mode))
        fcntl.flock(lock,fcntl.LOCK_EX)
        marker=att/"ready"
        if marker.exists() or marker.is_symlink():
            st=marker.lstat()
            require(stat.S_ISREG(st.st_mode) and st.st_uid==0)
            marker.unlink()
        running=run(["docker","ps","--filter","label=com.docker.compose.project="+project,
                     "--filter","label=com.docker.compose.service=realtime","--format","{{.ID}}"]).strip()
        require(not running)
        pid=owner_state(owner,project)
        ns=Path(f"/proc/{pid}/ns/net")
        fd=os.open(ns,os.O_RDONLY)
        try:
            nsstat=os.fstat(fd)
            require((nsstat.st_dev,nsstat.st_ino)!=(os.stat("/proc/self/ns/net").st_dev,os.stat("/proc/self/ns/net").st_ino))
            require(owner_state(owner,project)==pid and os.stat(ns).st_ino==nsstat.st_ino)
            pin=pins/str(nsstat.st_ino)
            if not pin.exists():
                with pin.open("x"):pass
                os.chmod(pin,0o600)
            st=pin.lstat()
            require(stat.S_ISREG(st.st_mode) and st.st_uid==0)
            mounted=subprocess.run(["mountpoint","-q",str(pin)]).returncode==0
            if not mounted:
                require(st.st_size==0)
                run(["mount","--no-canonicalize","--bind",f"/proc/self/fd/{fd}",str(pin)],fds=(fd,))
            require((os.stat(pin).st_dev,os.stat(pin).st_ino)==(nsstat.st_dev,nsstat.st_ino))
            tables=json.loads(nft(pin,"-j","list","tables"))["nftables"]
            exists=any(x.get("table",{}).get("family")=="inet" and x.get("table",{}).get("name")==TABLE for x in tables)
            if not exists:
                nft(pin,"--check","-f","-",data=RULES)
                nft(pin,"-f","-",data=RULES)
            verify_nft(pin)
            require(owner_state(owner,project)==pid and os.stat(ns).st_ino==nsstat.st_ino)
            boot=Path("/proc/sys/kernel/random/boot_id").read_text().strip()
            require(re.fullmatch(r"[a-f0-9-]{36}",boot))
            expected=f"{boot} net:[{nsstat.st_ino}]\n"
            with tempfile.NamedTemporaryFile(mode="w",dir=att,prefix=".ready-",delete=False) as tmp:
                try:
                    os.fchmod(tmp.fileno(),0o444);tmp.write(expected);tmp.flush();os.fsync(tmp.fileno())
                    os.replace(tmp.name,marker)
                finally:
                    if Path(tmp.name).exists():Path(tmp.name).unlink()
        finally:os.close(fd)
    print("REALTIME_TLS_NAMESPACE_ATTESTED")

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--owner",required=True);p.add_argument("--project",required=True)
    a=p.parse_args()
    try:attest(a.owner,a.project)
    except (OSError,ValueError,TypeError,KeyError,AttributeError,subprocess.CalledProcessError):
        print("REFUSED: Realtime TLS namespace could not be verified and attested",file=sys.stderr)
        raise SystemExit(1)
