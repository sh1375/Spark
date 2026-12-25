#!/usr/bin/env python3
"""Stage two-phase provider ACL deployment and rollback-only verification."""
from pathlib import Path
import sys,re
root=Path(__file__).resolve().parents[2]
dest=Path(sys.argv[1]).resolve()
m=root/"supabase"/"migrations"
names=("20261225050200_provider_credential_presence","20261225050300_provider_credential_read_acl")
sources=[(m/(n+".sql")).read_text() for n in names]
test=(root/"tests/database/providerCredentialReadAcl.sql").read_text()
for i,n in enumerate(names):
    assert not re.search(r"(?mi)^(BEGIN|COMMIT|ROLLBACK);[ \t]*$",sources[i])
    include="\\ir ../../supabase/migrations/"+n+".sql"
    assert test.count(include)==1
    test=test.replace(include,sources[i])
    version,label=n.split("_",1)
    body="SET lock_timeout='5s';\nSET statement_timeout='30s';\nBEGIN;\n"+sources[i]+f"\nINSERT INTO supabase_migrations.schema_migrations(version,name) VALUES ('{version}','{label}');\nCOMMIT;\n"
    with (dest/f"provider-phase{i+1}.sql").open("x") as f: f.write(body)
assert not re.search(r"(?mi)^COMMIT[ \t]*;",test)
assert len(re.findall(r"(?mi)^rollback[ \t]*;",test))==1
with (dest/"provider-dryrun.sql").open("x") as f: f.write("SET lock_timeout='5s';\nSET statement_timeout='30s';\n"+test)
print("PROVIDER_CANDIDATES_STAGED")
