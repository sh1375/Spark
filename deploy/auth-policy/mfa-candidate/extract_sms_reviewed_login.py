"""Extract only four exact reviewed login SMS functions from the authorized
local catalog export. The export itself is never committed or printed in logs.
"""
import hashlib,sys
from pathlib import Path
EXPECTED={
 "public.consume_sms_mfa_challenge_v3":"345a9c316f2e737cb0f4b7801dbcb8e30b8d4da3423ce918c4eff9d9cebc278a",
 "private.has_active_login_sms_mfa_grant_impl":"dd72e2a7905fd4bc1aa595da40fd7f69671b206a2097ded145457e09c78af587",
 "public.create_sms_mfa_challenge_v3":"945ea78ac076c76fb3f797450416ef8bbe71749c1a9e9ec6f5f6d3abceb55fa1",
 "public.has_active_login_sms_mfa_grant":"3aee3a1253483f7ac55328595f2d8fb3ca74486eb36cb8e6bae52d519e264a51",
}
RAW_EXPECTED={
    "public.consume_sms_mfa_challenge_v3":"d582bccc26793ff463fa7d916bef389ffde249f63a30a2d187303138655d31cf",
}
SIGNATURE_ARGS={
    "public.consume_sms_mfa_challenge_v3":"uuid,uuid,uuid,text",
    "private.has_active_login_sms_mfa_grant_impl":"uuid,uuid",
    "public.create_sms_mfa_challenge_v3":"uuid,uuid,text,text,text",
    "public.has_active_login_sms_mfa_grant":"uuid,uuid",
}
def reviewed_definition(name,definition):
    digest=hashlib.sha256(definition).hexdigest()
    if digest==EXPECTED[name]:
        return digest
    if RAW_EXPECTED.get(name)==digest and hashlib.sha256(
        definition.replace(b"\r\n",b"\n")
    ).hexdigest()==EXPECTED[name]:
        return digest
    raise ValueError(f"{name}: exact reviewed definition fingerprint mismatch")

def definitions(source):
    result=[]
    for name in EXPECTED:
        anchor=("CREATE OR REPLACE FUNCTION "+name+"(").encode()
        if source.count(anchor)!=1:
            raise ValueError(f"{name}: exact reviewed definition absent or duplicate")
        start=source.index(anchor)
        first=source.index(b"AS $function$",start)+len(b"AS $function$")
        end=source.index(b"$function$",first)+len(b"$function$")
        definition=source[start:end]
        reviewed_definition(name,definition)
        result.append((name,definition))
    return result

def extract(source):
    return b"\n".join(definition+b";\n" for _,definition in definitions(source))

def restore_sql(source):
    statements=[]
    for name,definition in definitions(source):
        signature=name+"("+SIGNATURE_ARGS[name]+")"
        digest=reviewed_definition(name,definition)
        statements.append(f"""DO $fixture_restore$
BEGIN
 IF current_setting('spark.sms_exchange_fixture',true) IS DISTINCT FROM 'enabled'
 THEN RAISE EXCEPTION 'REFUSED: missing disposable SMS fixture marker'; END IF;
 EXECUTE convert_from(decode('{definition.hex()}','hex'),'UTF8');
 IF encode(sha256(convert_to(rtrim(pg_get_functiondef(to_regprocedure('{signature}')),chr(13)||chr(10)),'UTF8')),'hex') IS DISTINCT FROM '{digest}'
 THEN RAISE EXCEPTION '{name}: restored definition byte fingerprint mismatch'; END IF;
END
$fixture_restore$;
""")
    return "\n".join(statements).encode()

if __name__=="__main__":
    if len(sys.argv) not in (2,3) or (len(sys.argv)==3 and sys.argv[2]!="--restore-verified"):
        raise SystemExit("Pass authorized reviewed catalog export path [--restore-verified]")
    source=Path(sys.argv[1]).read_bytes()
    sys.stdout.buffer.write(restore_sql(source) if len(sys.argv)==3 else extract(source))
