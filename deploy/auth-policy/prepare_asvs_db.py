#!/usr/bin/env python3
"""Stage ASVS migrations atomically for rollback-only preflight and final apply."""
from pathlib import Path
import re,sys
repo=Path(__file__).resolve().parents[2]
out=Path(sys.argv[1]).resolve()
assert out.is_dir()
names=("20261225080000_asvs_live_session_guard","20261225080001_asvs_revoke_native_sessions","20261225080002_asvs_targeted_native_revoke","20261225043500_rahyab_settings_private_read")
parts=[]
for name in names:
    text=(repo/"supabase"/"migrations"/(name+".sql")).read_text()
    if name.startswith("202612250800"):
        assert len(re.findall(r"(?m)^BEGIN;[ \t]*$",text))==1, name
        assert len(re.findall(r"(?m)^COMMIT;[ \t]*$",text))==1, name
        text=re.sub(r"(?m)^(BEGIN|COMMIT);[ \t]*$","",text)
    else:
        assert not re.search(r"(?mi)^(BEGIN|COMMIT|ROLLBACK);[ \t]*$",text),name
    parts.append(text)
body="SET lock_timeout='3s';\nSET statement_timeout='30s';\nBEGIN;\n"+"\n".join(parts)+"\n"
for name,last in (("asvs-dryrun.sql","ROLLBACK"),("asvs-apply.sql","COMMIT")):
    with (out/name).open("x") as f:
        f.write(body+last+";\n")
print("DB_CANDIDATES_STAGED",len(parts))
