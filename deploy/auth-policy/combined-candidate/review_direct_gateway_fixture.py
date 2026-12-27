#!/usr/bin/env python3
"""Local pre-transfer review for the exact bounded schema-only bundle."""
import json,re,sys,pathlib,hashlib
from extract_direct_gateway_fixture import scan
p=pathlib.Path(sys.argv[1]).resolve()
assert p.parent==pathlib.Path('/tmp') and p.name.startswith('spark-approved-schema-')
expected={'pre-data.sql','post-data.sql','functions.sql','metadata.json','schema.toc'}
assert {x.name for x in p.iterdir()}==expected
assert all(x.is_file() and not x.is_symlink() for x in p.iterdir())
meta=json.loads((p/'metadata.json').read_text())
assert sum(x[0]=='function' for x in meta)==18 and sum(x[0]=='table' for x in meta)==12
for name in ['pre-data.sql','post-data.sql','functions.sql']:
    t=(p/name).read_text()
    scan(t)
    # No top-level data-loading commands; function SQL may contain its own DML.
    if name!='functions.sql':
        assert not re.search(r'(?im)^\s*(?:COPY|INSERT|UPDATE|DELETE|TRUNCATE|SETVAL)\b',t)
    # Do not expose contents. Reject credential-shaped quoted strings,
    # embedded mailbox identifiers, or literal secrets in JSON.
    patterns=[r"(?i)'[^'\n]*[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}[^'\n]*'",
              r"(?i)'[0-9a-f]{32,}'",
              r"(?i)'[A-Za-z0-9+/=_-]{40,}'",
              r'(?i)"(?:password|passwd|secret|pepper|api_key|access_token|refresh_token|client_secret|private_key)"\s*:\s*"[^"]+"']
    for i,pat in enumerate(patterns,1):
        for m in re.finditer(pat,t):
            line=t.count(chr(10),0,m.start())+1
            if name=='functions.sql' and i==3 and line in (126,176,205,393):
                # The four flagged strings were locally reviewed with their
                # values masked: they are lookup key identifiers, not values.
                lines=t.splitlines()
                ctx=lines[line-1]
                end=m.end()-t.rfind('\n',0,m.start())-1
                lookup=(re.search(r"FROM public\.system_config WHERE section = '[^']+' AND key = '[^']+' LIMIT 1;",ctx) or
                        (re.search(r"AND sc\.key = '[^']+'",ctx) and any('FROM public.system_config sc' in v for v in lines[line-6:line])))
                if lookup and re.fullmatch(r"'[a-z]+(?:_[a-z0-9]+){3,}'",m.group()) and re.search(r"\b(?:sc\.)?key\s*=\s*"+re.escape(m.group()),ctx):
                    print(f'{name}: reviewed configuration lookup identifier at line {line}')
                    continue
            print(f'REFUSED {name}: literal category {i}, line {line} (value withheld)')
            sys.exit(65)
    print(f'{name}: SHA256 {hashlib.sha256(t.encode()).hexdigest()}')
print('LOCAL REVIEW PASS: 18 exact functions; 12 table structures; no row data; no detected credential literals. Fixture only.')
