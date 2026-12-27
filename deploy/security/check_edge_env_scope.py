#!/usr/bin/env python3
"""Regenerate/check the Edge worker capability matrix from direct and transitive
local imports. New dynamic environment access is refused and requires review.
No environment values, runtime credentials or third-party source are read.
"""
import argparse,json,pathlib,re
ROOT=pathlib.Path(__file__).resolve().parents[2]
FUNCTIONS=ROOT/'supabase/functions'
ROUTER=ROOT/'deploy/spark-cli/edge-main/index.ts'
BEGIN='// SPARK_WORKER_ENV_SCOPE_BEGIN'
END='// SPARK_WORKER_ENV_SCOPE_END'
ENV=re.compile(r"""Deno\.env\.get\(\s*(['"`])([A-Z][A-Z0-9_]+)\1\s*\)""")
DYNAMIC=re.compile(r"""Deno\.env\.get\(\s*[^'"`\s][^\n)]*\)""")
IMPORT=re.compile(r"""(?:\bfrom\s*|\bimport\s*(?=['"])|\bimport\s*\(\s*)(["'])(\.[^"'\s]+)\1""")
DYNAMIC_SOURCES={
  '_shared/cors.ts':('Deno.env.get(key)',{'PHONE_LOGIN_ALLOWED_ORIGINS','PUBLIC_API_BASE_URL','SPARK_ALLOWED_ORIGINS'}),
  'scheduler-dispatch/index.ts':('Deno.env.get(config.secretEnv)',{'DAILY_REPORT_CRON_SECRET','DECISION_DUE_CRON_SECRET','MINUTES_REMINDER_CRON_SECRET','NOTIFICATION_OUTBOX_CRON_SECRET'}),
}

def scope(root):
    seen=set(); keys=set(); pending=[root]
    while pending:
        path=pending.pop().resolve()
        if path in seen: continue
        if not path.is_relative_to(FUNCTIONS.resolve()) or not path.is_file():
            raise ValueError(f'Unresolved or external local import: {path.name}')
        seen.add(path); data=path.read_text(encoding='utf-8')
        rel=path.relative_to(FUNCTIONS).as_posix()
        if re.search(r'Deno\.env\.(?:toObject|has|set|delete)|process\.env|Bun\.env',data):
            raise ValueError(f'Unreviewed environment API in {rel}')
        direct=list(ENV.finditer(data))
        dynamic=list(DYNAMIC.finditer(data))
        if data.count('Deno.env.get(')!=len(direct)+len(dynamic):
            raise ValueError(f'Unparsed environment getter in {rel}')
        keys.update(m.group(2) for m in direct)
        if dynamic:
            known=DYNAMIC_SOURCES.get(rel)
            if not known or [m.group().strip() for m in dynamic]!=[known[0]]:
                raise ValueError(f'Dynamic env access requires review: {rel}')
            keys.update(known[1])
            if rel=='scheduler-dispatch/index.ts':
                configured=set(re.findall(r'secretEnv:\s*"([A-Z_]+)"',data))
                if configured!=known[1]: raise ValueError('Scheduler secret scope changed')
        for m in IMPORT.finditer(data): pending.append(path.parent/m.group(2))
    return sorted(keys)

def matrix():
    return {path.parent.name:scope(path) for path in sorted(FUNCTIONS.glob('*/index.ts'))}

def render(m):
    def compact(x): return json.dumps(x,separators=(',',':'),ensure_ascii=False)
    lines=[f'  {compact(k)}:{compact(v)},' for k,v in m.items()]
    return BEGIN+'\nconst workerEnvScope: Readonly<Record<string, readonly string[]>> = {\n'+'\n'.join(lines)+'\n};\n'+END

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--write',action='store_true')
    args=parser.parse_args()
    m=matrix(); source=ROUTER.read_text(encoding='utf-8')
    if source.count(BEGIN)!=1 or source.count(END)!=1: raise SystemExit('Missing Edge scope markers')
    pattern=re.compile(re.escape(BEGIN)+r'.*?'+re.escape(END),re.S)
    candidate=pattern.sub(lambda _:render(m),source,count=1)
    if candidate!=source:
        # Compare actual scopes, not whitespace. A difference in keys is still
        # fatal; report just capability names, never their values.
        old=pattern.search(source).group()
        parsed={}
        for line in old.splitlines()[2:-2]:
            match=re.fullmatch(r'\s*("[^"]+"):(\[[^\n]*\]),\s*',line)
            if not match: raise SystemExit('Malformed worker env scope')
            name=json.loads(match.group(1))
            if name in parsed: raise SystemExit('Duplicate worker env scope')
            parsed[name]=json.loads(match.group(2))
        if parsed!=m:
            for name in sorted(set(parsed)|set(m)):
                if parsed.get(name)!=m.get(name):
                    print(f'SCOPE_DIFF {name} removed={sorted(set(parsed.get(name,[]))-set(m.get(name,[])))} added={sorted(set(m.get(name,[]))-set(parsed.get(name,[])))}')
            if not args.write: raise SystemExit('Edge worker env scope stale; review and regenerate')
        if args.write: ROUTER.write_text(candidate,encoding='utf-8')
    if 'Deno.env.toObject()' in candidate:raise SystemExit('Edge router exposes the whole process environment')
    print(f'EDGE_ENV_SCOPE_OK functions={len(m)} direct_db={sum("SUPABASE_DB_URL" in names for names in m.values())} native_key={sum("SPARK_NATIVE_PASSWORD_CODE_KEY" in names for names in m.values())}')
if __name__=='__main__': main()
