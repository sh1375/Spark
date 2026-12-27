#!/usr/bin/env python3
"""Generate independent server-only SSO secrets once, without printing them.
Use --initialize only during a fresh install or after verifying SSO has no saved configuration.
"""
import argparse
import base64
import fcntl
import os
import pathlib
import re
import secrets
import stat
import tempfile

KEYS = ("SPARK_BANK_SSO_ENCRYPTION_KEY", "SPARK_BANK_SSO_ADMIN_KEY")

def validate(value):
    if not re.fullmatch(r"[A-Za-z0-9_-]{43}", value):
        raise ValueError("Invalid SSO key format")
    raw = base64.urlsafe_b64decode(value + "=")
    if len(raw) != 32 or base64.urlsafe_b64encode(raw).decode().rstrip("=") != value:
        raise ValueError("Invalid SSO key encoding")
    return raw

def ensure(path, initialize=False):
    path = pathlib.Path(path)
    lock = path.with_name(path.name + ".bank-sso.lock")
    fd = os.open(lock, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        st = path.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid != os.geteuid() or st.st_mode & 0o077:
            raise ValueError("SSO environment must be a private regular file owned by the operator")
        txt = path.read_text(encoding="utf-8")
        values = {}
        for key in KEYS:
            rows = re.findall(r"(?m)^\s*(?:export[ \t]+)?"+key+r"[ \t]*=(.*)$",txt)
            if len(rows)>1:
                raise ValueError("Duplicate SSO key")
            if rows:
                values[key] = rows[0].strip().strip('"').strip("'")
        present = [k for k in KEYS if values.get(k)]
        if len(present)==2:
            if validate(values[KEYS[0]])==validate(values[KEYS[1]]):
                raise ValueError("SSO keys must be independent")
            return False
        if present or not initialize:
            raise ValueError("SSO key incomplete or absent; refuse unsafe rotation")
        # Replace blank placeholders only. The private environment never leaves the host.
        for key in KEYS:
            txt=re.sub(r"(?m)^\s*(?:export[ \t]+)?"+key+r"[ \t]*=.*(?:\n|$)","",txt)
        txt=txt.rstrip("\n")+"\n"+"\n".join(k+"="+secrets.token_urlsafe(32) for k in KEYS)+"\n"
        tmp_fd,tmp=tempfile.mkstemp(prefix=".sso-env-",dir=path.parent)
        try:
            with os.fdopen(tmp_fd,"w",encoding="utf-8") as out:
                out.write(txt);out.flush();os.fsync(out.fileno())
            os.replace(tmp,path)
        finally:
            if os.path.exists(tmp):os.unlink(tmp)
        return True
    finally:
        os.close(fd)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("env",type=pathlib.Path)
    parser.add_argument("--initialize",action="store_true")
    args=parser.parse_args()
    try:
        changed=ensure(args.env,args.initialize)
    except (OSError,ValueError) as err:
        raise SystemExit("SSO key provisioning refused: "+str(err))
    print("SSO_KEYS_INITIALIZED" if changed else "SSO_KEYS_PRESERVED")

if __name__=="__main__":main()
