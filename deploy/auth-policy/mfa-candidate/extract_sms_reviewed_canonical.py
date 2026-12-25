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
