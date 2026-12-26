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
def extract(source):
    result=[]
    for name in EXPECTED:
        anchor="CREATE OR REPLACE FUNCTION "+name+"("
        if source.count(anchor)!=1:
            raise ValueError(f"{name}: exact reviewed definition absent or duplicate")
        start=source.index(anchor)
        first=source.index("AS $function$",start)+len("AS $function$")
        end=source.index("$function$",first)+len("$function$")
        definition=source[start:end].strip()
        if hashlib.sha256(definition.encode()).hexdigest()!=EXPECTED[name]:
            raise ValueError(f"{name}: reviewed definition fingerprint mismatch")
        result.append(definition+";\n")
    return "\n".join(result)
if __name__=="__main__":
    if len(sys.argv)!=2: raise SystemExit("Pass authorized reviewed catalog export path")
    print(extract(Path(sys.argv[1]).read_text(encoding="utf-8-sig")))
