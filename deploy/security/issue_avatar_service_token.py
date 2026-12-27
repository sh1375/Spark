#!/usr/bin/env python3
"""Root-only issuer for the dedicated avatar service. No network or stdout tokens.
The worker receives only a short-lived JWT and public anon API key, not the
Supabase signing secret. Do not mount the signing secret into any worker.
"""
import argparse
import base64
import hashlib
import hmac
import json
import os
import pathlib
import re
import secrets
import stat
import tempfile
import time
import uuid

ROLE = 'spark_avatar_worker'
UID = 0
GID = 65532
TTL = 300

def b64(data):
    return base64.urlsafe_b64encode(data).rstrip(b'=').decode('ascii')

def decode(value):
    return base64.urlsafe_b64decode(value + '=' * (-len(value) % 4))

def signature(key, message):
    return b64(hmac.new(key.encode('utf-8'), message.encode('ascii'), hashlib.sha256).digest())

def json_segment(data):
    return b64(json.dumps(data, sort_keys=True, separators=(',', ':')).encode())

def load_signing_secret(path):
    # The administrator supplies the existing root-only Supabase env file. Do
    # not source a shell file or print any part of it.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, 'r', encoding='utf-8') as stream:
        st = os.fstat(stream.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_uid != UID or st.st_mode & 0o077 or st.st_size > 1024*1024:
            raise ValueError('Unsafe signing environment file')
        vals = {}
        for line in stream:
            for name in ('JWT_SECRET','ANON_KEY'):
                if line.startswith(name+'='):
                    if name in vals: raise ValueError('Duplicate signing configuration')
                    value = line.split('=',1)[1].strip()
                    if len(value)>=2 and value[0]==value[-1] and value[0] in ('"', "'"):
                        value=value[1:-1]
                    vals[name]=value
    key=vals.get('JWT_SECRET','')
    anon=vals.get('ANON_KEY','')
    if len(key)<32 or not re.fullmatch(r'[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+',anon):
        raise ValueError('Legacy signed API key required for HS256 service issuer')
    head,payload,sig=anon.split('.')
    if json.loads(decode(head)).get('alg')!='HS256' or json.loads(decode(payload)).get('role')!='anon' or not hmac.compare_digest(sig,signature(key,head+'.'+payload)):
        raise ValueError('Signing secret does not match the existing anon key')
    return key

def mint(key, service_id, now):
    if not isinstance(now,int) or len(key)<32:
        raise ValueError('Invalid signing parameters')
    service_id = str(uuid.UUID(service_id))
    header = json_segment({'alg':'HS256','typ':'JWT'})
    payload = json_segment({'iss':'supabase','aud':'authenticated','role':ROLE,'sub':service_id,
        'iat':now,'exp':now+TTL,'jti':secrets.token_hex(16)})
    message=header+'.'+payload
    return message+'.'+signature(key,message)

def atomic_token(directory, token):
    p=pathlib.Path(directory)
    # Require the dedicated directory to exist and be root-controlled. Open
    # relative to its descriptor so replacing a symlink cannot redirect a write.
    dfd=os.open(p,os.O_DIRECTORY|os.O_NOFOLLOW)
    tmp=None
    try:
        st=os.fstat(dfd)
        if st.st_uid!=UID or st.st_gid!=GID or stat.S_IMODE(st.st_mode)!=0o750:
            raise ValueError('Unsafe avatar token directory')
        tmp='.token-'+secrets.token_hex(16)
        fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=dfd)
        with os.fdopen(fd,'w',encoding='ascii') as stream:
            os.fchown(stream.fileno(),UID,GID)
            os.fchmod(stream.fileno(),0o640)
            stream.write(token+'\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp,'token.jwt',src_dir_fd=dfd,dst_dir_fd=dfd)
        tmp=None
        os.fsync(dfd)
    finally:
        if tmp is not None:
            try: os.unlink(tmp,dir_fd=dfd)
            except FileNotFoundError: pass
        os.close(dfd)

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--signing-env',required=True)
    parser.add_argument('--token-dir',required=True)
    parser.add_argument('--service-id',required=True,help='Dedicated non-user UUID for this worker instance')
    args=parser.parse_args()
    if os.geteuid()!=UID: raise SystemExit('Issuer must run as root')
    try:
        key=load_signing_secret(args.signing_env)
        atomic_token(args.token_dir,mint(key,args.service_id,int(time.time())))
    except (OSError,ValueError,TypeError,KeyError):
        # No raw errors or secret path/value in process output.
        raise SystemExit('Avatar token issuance failed (check root ownership, configuration and signing key)')

if __name__=='__main__': main()
