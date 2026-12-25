#!/usr/bin/env python3
"""Stage deny rules for task attachment URL capabilities; preserve all other routing."""
import re,sys
from pathlib import Path
src,dst=map(Path,sys.argv[1:])
assert src.is_file() and not dst.exists()
text=src.read_text()
if "object/sign/task-attachments" in text or "object/upload/sign/task-attachments" in text:
    raise SystemExit("Task routes already present: review rather than duplicate")
anchor=re.compile(r"(?m)^(?P<i>[ \t]*)location \^~ /storage/v1/object/upload/sign/minutes-attachments/ \{ return 403; \}\n")
def deny(m):
    i=m.group("i")
    paths=("object/sign/task-attachments","object/upload/sign/task-attachments")
    return m.group()+"".join(f"{i}location = /storage/v1/{p} {{ return 403; }}\n{i}location ^~ /storage/v1/{p}/ {{ return 403; }}\n" for p in paths)
out,n=anchor.subn(deny,text)
if not n or n!=text.count("location ^~ /storage/v1/ {"):
    raise SystemExit("Unexpected storage route count")
dst.write_text(out)
print("TASK_NGINX_CANDIDATE",n)
