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
    assert not re.search(r"(?mi)^(BEGIN|COMMIT|ROLLBACK);[ \t]*$",text),name
    version, migration_name=name.split("_",1)
    # Manager uses this same ledger; record atomically with the tested DDL.
    assert version.isdigit() and len(version)==14 and re.fullmatch(r"[A-Za-z0-9_]+",migration_name)
    parts.append(text+"\nINSERT INTO supabase_migrations.schema_migrations(version,name) VALUES ('"+version+"','"+migration_name+"');\n")
body="SET lock_timeout='3s';\nSET statement_timeout='30s';\nBEGIN;\n"+"\n".join(parts)+"\n"
for name,last in (("asvs-dryrun.sql","ROLLBACK"),("asvs-apply.sql","COMMIT")):
    with (out/name).open("x") as f:
        f.write(body+last+";\n")
print("DB_CANDIDATES_STAGED",len(parts))
