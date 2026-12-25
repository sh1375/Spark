#!/usr/bin/env python3
"""Narrow Spark Nginx Realtime route validator/rewriter. Never prints config."""
import argparse, os, re, shutil, subprocess, tempfile
from pathlib import Path
LOCATION = re.compile(r'^([ \t]*)location[ \t]+\^~[ \t]+/realtime/v1/[ \t]*\{[ \t]*$', re.M)
BLOCK_END = re.compile(r'^[ \t]*}[ \t]*$', re.M)
DIRECT = re.compile(r'^[ \t]*proxy_pass[ \t]+http://127\.0\.0\.1:8000[ \t]*;[ \t]*$', re.M)
GUARDED = re.compile(r'^[ \t]*proxy_pass[ \t]+http://127\.0\.0\.1:8098[ \t]*;[ \t]*$', re.M)
ALL_PROXY = re.compile(r'^\s*proxy_pass\b[^;]*;', re.M)
ANY_RT = re.compile(r'^\s*location\s+[^\n{]*realtime[^\n{]*\{', re.M | re.I)
LOG_OFF = re.compile(r'^[ \t]*access_log[ \t]+off;[ \t]*$', re.M)
def blocks(text):
    matches=list(LOCATION.finditer(text))
    if len(matches) != len(list(ANY_RT.finditer(text))):
        raise SystemExit("REFUSED: unexpected Realtime location; inspect vhost routing")
    for start in matches:
        end=BLOCK_END.search(text,start.end())
        if not end: raise SystemExit("REFUSED: unclosed Realtime block")
        yield start, end, text[start.end():end.start()]
def render(text):
    edits=[]
    for start,end,body in blocks(text):
        if len(ALL_PROXY.findall(body))!=1 or not (DIRECT.search(body) or GUARDED.search(body)):
            raise SystemExit("REFUSED: unrecognized Realtime upstream")
        new=DIRECT.sub(lambda _: start.group(1)+"    proxy_pass http://127.0.0.1:8098;", body)
        if not LOG_OFF.search(new):
            new="\n"+start.group(1)+"    access_log off;"+new
        edits.append((start.end(),end.start(),new))
    for a,b,v in reversed(edits): text=text[:a]+v+text[b:]
    return text,len(edits)
def check():
    result=subprocess.run(["nginx","-T"],capture_output=True,text=True)
    if result.returncode: raise SystemExit("REFUSED: nginx configuration invalid")
    count=0
    for _,_,body in blocks(result.stdout):
        count+=1
        if not GUARDED.search(body) or len(ALL_PROXY.findall(body))!=1 or not LOG_OFF.search(body):
            raise SystemExit("REFUSED: active Realtime route bypasses guard or logs requests")
    if not count: raise SystemExit("REFUSED: no explicit Realtime routes")
    print("REALTIME_ROUTE_GUARDED="+str(count))
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--check",action="store_true")
    parser.add_argument("--backup",type=Path)
    parser.add_argument("sites",nargs="*",type=Path)
    args=parser.parse_args()
    if args.check: check(); return
    if not args.backup or not args.sites: parser.error("provide explicit site files and backup directory")
    args.backup.mkdir(mode=0o700,parents=True,exist_ok=False)
    files=[]
    for site in args.sites:
        site=site.resolve(strict=True)
        if not site.is_file() or not str(site).startswith("/etc/nginx/"): raise SystemExit("REFUSED: site must resolve inside /etc/nginx")
        old=site.read_text();new,count=render(old)
        if not count: raise SystemExit("REFUSED: no Realtime route in supplied site")
        files.append((site,old,new))
    if len({s for s,_,_ in files})!=len(files): raise SystemExit("REFUSED: duplicate site path")
    for i,(site,old,new) in enumerate(files):
        if old==new: continue
        backup=args.backup/str(i)
        shutil.copy2(site,backup)
        (args.backup/(str(i)+".path")).write_text(str(site))
        st=site.stat();fd,name=tempfile.mkstemp(prefix=".spark-realtime-",dir=site.parent)
        try:
            with os.fdopen(fd,"w") as f: f.write(new); f.flush(); os.fsync(f.fileno())
            os.chmod(name,st.st_mode&0o777);os.chown(name,st.st_uid,st.st_gid);os.replace(name,site)
        finally:
            if os.path.exists(name): os.unlink(name)
    print("REALTIME_ROUTE_FILES_PREPARED")
if __name__=="__main__": main()
, re.M)
DIRECT = re.compile(r'^[ \t]*proxy_pass[ \t]+http://127\.0\.0\.1:8000[ \t]*;[ \t]*$', re.M)
GUARDED = re.compile(r'^[ \t]*proxy_pass[ \t]+http://127\.0\.0\.1:8098[ \t]*;[ \t]*$', re.M)
ALL_PROXY = re.compile(r'^\s*proxy_pass\b[^;]*;', re.M)
ANY_RT = re.compile(r'^\s*location\s+[^\n{]*realtime[^\n{]*\{', re.M | re.I)
LOG_OFF = re.compile(r'^[ \t]*access_log[ \t]+off;[ \t]*$', re.M)
def blocks(text):
    matches=list(LOCATION.finditer(text))
    if len(matches) != len(list(ANY_RT.finditer(text))):
        raise SystemExit("REFUSED: unexpected Realtime location; inspect vhost routing")
    for start in matches:
        end=BLOCK_END.search(text,start.end())
        if not end: raise SystemExit("REFUSED: unclosed Realtime block")
        yield start, end, text[start.end():end.start()]
def render(text):
    edits=[]
    for start,end,body in blocks(text):
        if len(ALL_PROXY.findall(body))!=1 or not (DIRECT.search(body) or GUARDED.search(body)):
            raise SystemExit("REFUSED: unrecognized Realtime upstream")
        new=DIRECT.sub(lambda _: start.group(1)+"    proxy_pass http://127.0.0.1:8098;", body)
        if not LOG_OFF.search(new):
            new="\n"+start.group(1)+"    access_log off;"+new
        edits.append((start.end(),end.start(),new))
    for a,b,v in reversed(edits): text=text[:a]+v+text[b:]
    return text,len(edits)
def check():
    result=subprocess.run(["nginx","-T"],capture_output=True,text=True)
    if result.returncode: raise SystemExit("REFUSED: nginx configuration invalid")
    count=0
    for _,_,body in blocks(result.stdout):
        count+=1
        if not GUARDED.search(body) or len(ALL_PROXY.findall(body))!=1 or not LOG_OFF.search(body):
            raise SystemExit("REFUSED: active Realtime route bypasses guard or logs requests")
    if not count: raise SystemExit("REFUSED: no explicit Realtime routes")
    print("REALTIME_ROUTE_GUARDED="+str(count))
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--check",action="store_true")
    parser.add_argument("--backup",type=Path)
    parser.add_argument("sites",nargs="*",type=Path)
    args=parser.parse_args()
    if args.check: check(); return
    if not args.backup or not args.sites: parser.error("provide explicit site files and backup directory")
    args.backup.mkdir(mode=0o700,parents=True,exist_ok=False)
    files=[]
    for site in args.sites:
        site=site.resolve(strict=True)
        if not site.is_file() or not str(site).startswith("/etc/nginx/"): raise SystemExit("REFUSED: site must resolve inside /etc/nginx")
        old=site.read_text();new,count=render(old)
        if not count: raise SystemExit("REFUSED: no Realtime route in supplied site")
        files.append((site,old,new))
    if len({s for s,_,_ in files})!=len(files): raise SystemExit("REFUSED: duplicate site path")
    for i,(site,old,new) in enumerate(files):
        if old==new: continue
        backup=args.backup/str(i)
        shutil.copy2(site,backup)
        (args.backup/(str(i)+".path")).write_text(str(site))
        st=site.stat();fd,name=tempfile.mkstemp(prefix=".spark-realtime-",dir=site.parent)
        try:
            with os.fdopen(fd,"w") as f: f.write(new); f.flush(); os.fsync(f.fileno())
            os.chmod(name,st.st_mode&0o777);os.chown(name,st.st_uid,st.st_gid);os.replace(name,site)
        finally:
            if os.path.exists(name): os.unlink(name)
    print("REALTIME_ROUTE_FILES_PREPARED")
if __name__=="__main__": main()
, re.M)
def blocks(text):
    matches=list(LOCATION.finditer(text))
    if len(matches) != len(list(ANY_RT.finditer(text))):
        raise SystemExit("REFUSED: unexpected Realtime location; inspect vhost routing")
    for start in matches:
        end=BLOCK_END.search(text,start.end())
        if not end: raise SystemExit("REFUSED: unclosed Realtime block")
        yield start, end, text[start.end():end.start()]
def render(text):
    edits=[]
    for start,end,body in blocks(text):
        if len(ALL_PROXY.findall(body))!=1 or not (DIRECT.search(body) or GUARDED.search(body)):
            raise SystemExit("REFUSED: unrecognized Realtime upstream")
        new=DIRECT.sub(lambda _: start.group(1)+"    proxy_pass http://127.0.0.1:8098;", body)
        if not LOG_OFF.search(new):
            new="\n"+start.group(1)+"    access_log off;"+new
        edits.append((start.end(),end.start(),new))
    for a,b,v in reversed(edits): text=text[:a]+v+text[b:]
    return text,len(edits)
def check():
    result=subprocess.run(["nginx","-T"],capture_output=True,text=True)
    if result.returncode: raise SystemExit("REFUSED: nginx configuration invalid")
    count=0
    for _,_,body in blocks(result.stdout):
        count+=1
        if not GUARDED.search(body) or len(ALL_PROXY.findall(body))!=1 or not LOG_OFF.search(body):
            raise SystemExit("REFUSED: active Realtime route bypasses guard or logs requests")
    if not count: raise SystemExit("REFUSED: no explicit Realtime routes")
    print("REALTIME_ROUTE_GUARDED="+str(count))
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--check",action="store_true")
    parser.add_argument("--backup",type=Path)
    parser.add_argument("sites",nargs="*",type=Path)
    args=parser.parse_args()
    if args.check: check(); return
    if not args.backup or not args.sites: parser.error("provide explicit site files and backup directory")
    args.backup.mkdir(mode=0o700,parents=True,exist_ok=False)
    files=[]
    for site in args.sites:
        site=site.resolve(strict=True)
        if not site.is_file() or not str(site).startswith("/etc/nginx/"): raise SystemExit("REFUSED: site must resolve inside /etc/nginx")
        old=site.read_text();new,count=render(old)
        if not count: raise SystemExit("REFUSED: no Realtime route in supplied site")
        files.append((site,old,new))
    if len({s for s,_,_ in files})!=len(files): raise SystemExit("REFUSED: duplicate site path")
    for i,(site,old,new) in enumerate(files):
        if old==new: continue
        backup=args.backup/str(i)
        shutil.copy2(site,backup)
        (args.backup/(str(i)+".path")).write_text(str(site))
        st=site.stat();fd,name=tempfile.mkstemp(prefix=".spark-realtime-",dir=site.parent)
        try:
            with os.fdopen(fd,"w") as f: f.write(new); f.flush(); os.fsync(f.fileno())
            os.chmod(name,st.st_mode&0o777);os.chown(name,st.st_uid,st.st_gid);os.replace(name,site)
        finally:
            if os.path.exists(name): os.unlink(name)
    print("REALTIME_ROUTE_FILES_PREPARED")
if __name__=="__main__": main()
, re.M)
DIRECT = re.compile(r'^[ \t]*proxy_pass[ \t]+http://127\.0\.0\.1:8000[ \t]*;[ \t]*$', re.M)
GUARDED = re.compile(r'^[ \t]*proxy_pass[ \t]+http://127\.0\.0\.1:8098[ \t]*;[ \t]*$', re.M)
ALL_PROXY = re.compile(r'^\s*proxy_pass\b[^;]*;', re.M)
ANY_RT = re.compile(r'^\s*location\s+[^\n{]*realtime[^\n{]*\{', re.M | re.I)
LOG_OFF = re.compile(r'^[ \t]*access_log[ \t]+off;[ \t]*$', re.M)
def blocks(text):
    matches=list(LOCATION.finditer(text))
    if len(matches) != len(list(ANY_RT.finditer(text))):
        raise SystemExit("REFUSED: unexpected Realtime location; inspect vhost routing")
    for start in matches:
        end=BLOCK_END.search(text,start.end())
        if not end: raise SystemExit("REFUSED: unclosed Realtime block")
        yield start, end, text[start.end():end.start()]
def render(text):
    edits=[]
    for start,end,body in blocks(text):
        if len(ALL_PROXY.findall(body))!=1 or not (DIRECT.search(body) or GUARDED.search(body)):
            raise SystemExit("REFUSED: unrecognized Realtime upstream")
        new=DIRECT.sub(lambda _: start.group(1)+"    proxy_pass http://127.0.0.1:8098;", body)
        if not LOG_OFF.search(new):
            new="\n"+start.group(1)+"    access_log off;"+new
        edits.append((start.end(),end.start(),new))
    for a,b,v in reversed(edits): text=text[:a]+v+text[b:]
    return text,len(edits)
def check():
    result=subprocess.run(["nginx","-T"],capture_output=True,text=True)
    if result.returncode: raise SystemExit("REFUSED: nginx configuration invalid")
    count=0
    for _,_,body in blocks(result.stdout):
        count+=1
        if not GUARDED.search(body) or len(ALL_PROXY.findall(body))!=1 or not LOG_OFF.search(body):
            raise SystemExit("REFUSED: active Realtime route bypasses guard or logs requests")
    if not count: raise SystemExit("REFUSED: no explicit Realtime routes")
    print("REALTIME_ROUTE_GUARDED="+str(count))
def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--check",action="store_true")
    parser.add_argument("--backup",type=Path)
    parser.add_argument("sites",nargs="*",type=Path)
    args=parser.parse_args()
    if args.check: check(); return
    if not args.backup or not args.sites: parser.error("provide explicit site files and backup directory")
    args.backup.mkdir(mode=0o700,parents=True,exist_ok=False)
    files=[]
    for site in args.sites:
        site=site.resolve(strict=True)
        if not site.is_file() or not str(site).startswith("/etc/nginx/"): raise SystemExit("REFUSED: site must resolve inside /etc/nginx")
        old=site.read_text();new,count=render(old)
        if not count: raise SystemExit("REFUSED: no Realtime route in supplied site")
        files.append((site,old,new))
    if len({s for s,_,_ in files})!=len(files): raise SystemExit("REFUSED: duplicate site path")
    for i,(site,old,new) in enumerate(files):
        if old==new: continue
        backup=args.backup/str(i)
        shutil.copy2(site,backup)
        (args.backup/(str(i)+".path")).write_text(str(site))
        st=site.stat();fd,name=tempfile.mkstemp(prefix=".spark-realtime-",dir=site.parent)
        try:
            with os.fdopen(fd,"w") as f: f.write(new); f.flush(); os.fsync(f.fileno())
            os.chmod(name,st.st_mode&0o777);os.chown(name,st.st_uid,st.st_gid);os.replace(name,site)
        finally:
            if os.path.exists(name): os.unlink(name)
    print("REALTIME_ROUTE_FILES_PREPARED")
if __name__=="__main__": main()
