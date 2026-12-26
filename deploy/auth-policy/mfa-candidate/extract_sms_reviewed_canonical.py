"""Extract exact reviewed canonical and switch definitions from local schema-only export."""
import hashlib,sys
from pathlib import Path
EXPECTED={
  "private.evaluate_current_auth_access_legacy": "8538a2569f29bb5f42dfb3948dd0062990c731123ba77cffd2d44df290b129f8",
  "private.evaluate_current_auth_access": "b8bad8049fac2d4a970d49fc43bb43c062d1887994ca1338f6eb947f00285bc6",
  "private.get_my_auth_access_state_v3": "a1785cfc7e9a129d7e60048d3996e241bccf65081aa8b8f59449c55fabed805c",
  "public.get_my_auth_access_state_v3": "9ed568810cf0c68e3d05a862c13a0846fdbbc5160cd24eaf977245d1d2fd258d",
  "private.begin_mfa_method_switch_impl": "570414d2f9400c7b92ce432177639c67a693e8284300ca84fcc4d40073479162",
  "public.begin_mfa_method_switch": "5c99fece0bf7265ceec198a243fa504650223a59aa0f029fdadbe8c36b3be0a0",
  "private.confirm_mfa_method_switch_current_impl": "6e1cd821943a74c44d490bb0ffe0490e02d47c5d6295e23e2543960e3b3e7ca4",
  "public.confirm_mfa_method_switch_current": "d4d490701c75655285de60216925fbd93262836a0ac3ba961fae2d746a9e3a43",
  "public.consume_mfa_challenge_rate_limit": "e7737e2a41cab6e3c0f18fd774d2fcd9bbd4bb1c28053d321f9bd8558d785cd5",
  "public.enroll_sms_factor_from_auth_phone": "98388f57a28a43a2fb494653e6425e41d3c7c87c2a77f786d82aeae4ee961e02",
  "public.get_custom_mfa_readiness": "c66ff46e85ad397cfad5f512e0870cf621cd3ef6b9a003929d72e790815c940e",
  "public.guard_canonical_mfa_method": "417951ff8ffe674f6fa27bf955ee66c0a9691e52ccfa0f019681f8882cac24dd",
  "public.spark_realtime_authorize_v1": "fe894ffbfeb4619de3ca45fe046e8be6a26b39d9729b43a1e938d30e373182cf"
}
RAW_EXPECTED={
    "private.begin_mfa_method_switch_impl": "ccf07f2bbcf274aaf6df66efdfd5b1dbc641ab3d1ab3151a24744e2f23091637",
    "private.confirm_mfa_method_switch_current_impl": "132d47905f583493ca99eb05e38bf5057bf0dbb2cc41eb0b99df5ff0385f76af",
    "private.evaluate_current_auth_access": "30322ae6def83d5b822168c0eec25611e6c2e897abac29c8f0c954d54915af42",
    "public.begin_mfa_method_switch": "a67b3d3dbb7abc8df50ca46781a5cb63a61a15c2e7c8afb4ceb0d7e000cc3ff1",
    "public.confirm_mfa_method_switch_current": "8af85745d993df590f21cecec3221e96707d847aa302471efd126556fb0ca00a",
    "public.get_custom_mfa_readiness": "2742548eb5c71e9ea0691f9d0b69bec8f7a6057c0bc8d37a5c9a6c8053d15410",
    "public.guard_canonical_mfa_method": "7af777ac62dfb2af12766aaad9c8ae54bc7f7b56e12079075f725f6e4019778d",
}
def reviewed_definition(name, definition):
    # Only the two exact reviewed byte representations are accepted. Generic
    # newline normalization is never used as an alternative fingerprint test.
    digest=hashlib.sha256(definition).hexdigest()
    if digest==EXPECTED[name]:
        return digest
    if RAW_EXPECTED.get(name)==digest and hashlib.sha256(
        definition.replace(b"\r\n",b"\n")
    ).hexdigest()==EXPECTED[name]:
        return digest
    raise ValueError(f"{name}: reviewed definition fingerprint mismatch")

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
        # Preserve internal raw bytes, including CRLF in the function body.
        result.append((name,definition))
    return result

def extract(source):
    return b"\n".join(definition+b";\n" for _,definition in definitions(source))
SIGNATURE_ARGS={
    "private.begin_mfa_method_switch_impl": "text",
    "public.begin_mfa_method_switch": "text",
    "private.confirm_mfa_method_switch_current_impl": "uuid",
    "public.confirm_mfa_method_switch_current": "uuid",
    "public.consume_mfa_challenge_rate_limit": "uuid,uuid,text,integer,integer,integer,integer",
    "public.enroll_sms_factor_from_auth_phone": "uuid,text",
}

def restore_sql(source):
    # Hex encoding prevents the client from silently rewriting line endings
    # inside the reviewed PL/pgSQL dollar-quoted function bodies.
    statements=[]
    for name,definition in definitions(source):
        signature=name+"("+SIGNATURE_ARGS.get(name,"")+")"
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
