#!/usr/bin/env python3
"""Stage narrowly scoped minutes attachment routing; never edits a live file."""
import re
import sys
from pathlib import Path
src, dst = map(Path, sys.argv[1:])
assert src.is_file() and not dst.exists()
text = src.read_text()
chat = re.compile(r"(?m)^(?P<i>[ \t]*)location = /functions/v1/chat-attachment-upload \{\n[\s\S]*?^(?P=i)\}")
blocks = list(chat.finditer(text))
storage = re.compile(r"(?m)^(?P<i>[ \t]*)location \^~ /storage/v1/ \{")
stores = list(storage.finditer(text))
if not blocks or len(blocks) != len(stores):
    raise SystemExit("Unexpected active routing layout; review manually")
if re.search(r"location [=^~ ]+ /functions/v1/minutes-attachment-upload\b",text) or "object/sign/minutes-attachments" in text or "object/upload/sign/minutes-attachments" in text:
    raise SystemExit("Minutes routes already present: review rather than duplicate")
def clone(m):
    block=m.group()
    new=block.replace("/chat-attachment-upload", "/minutes-attachment-upload")
    new,n=re.subn(r"client_max_body_size\s+\d+[mM];", "client_max_body_size 21m;", new)
    if n!=1:
        raise SystemExit("Missing or repeated upload size limit")
    return block+"\n\n"+new
out=chat.sub(clone,text)
def deny(m):
    i=m.group("i")
    paths=("object/sign/minutes-attachments","object/upload/sign/minutes-attachments")
    rules="".join(f"{i}location = /storage/v1/{p} {{ return 403; }}\n{i}location ^~ /storage/v1/{p}/ {{ return 403; }}\n" for p in paths)
    return rules+"\n"+m.group()
out=storage.sub(deny,out)
assert out.count("location = /functions/v1/minutes-attachment-upload {")==len(blocks)
assert out.count("location = /storage/v1/object/sign/minutes-attachments {")==len(stores)
dst.write_text(out)
print("MINUTES_NGINX_CANDIDATE",len(blocks),len(stores))
