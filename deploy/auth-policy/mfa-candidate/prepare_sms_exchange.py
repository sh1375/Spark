"""Install staged SMS proof exchange on top of pinned MFA generation candidate."""
from pathlib import Path
import subprocess,sys

PIN="2732acc2ae3ded09b71f5964decc631b8a2fe6bb"
ANCHOR='\t\tr.With(api.requireAuthentication).Post("/logout", api.Logout)\n'
ROUTE='\t\tr.With(api.requireAuthentication).With(api.limitHandler(api.limiterOpts.Verify)).Post("/spark/sms-mfa-exchange", api.SparkSmsMfaExchange)\n'
def patch_router(text):
    if text.count(ANCHOR)!=1 or ROUTE in text:
        raise ValueError("Reviewed native router anchor missing, ambiguous or patched")
    return text.replace(ANCHOR,ANCHOR+ROUTE,1)

def main():
    src=Path(sys.argv[1]).resolve()
    if subprocess.check_output(["git","-C",str(src),"rev-parse","HEAD"],text=True).strip()!=PIN:
        raise SystemExit("Incorrect upstream source")
    if not (src/"internal/api/spark_auth_generation.go").is_file():
        raise SystemExit("TOTP generation candidate required first")
    here=Path(__file__).resolve().parent
    destination=src/"internal/api"
    files=("spark_sms_mfa_exchange.go","spark_sms_mfa_exchange_test.go")
    for p in files:
        if (destination/p).exists():raise SystemExit("SMS candidate already installed")
    router=destination/"api.go"
    new=patch_router(router.read_text())
    for p in files:(destination/p).write_text((here/p).read_text(),encoding="utf-8")
    router.write_text(new,encoding="utf-8")
    print("Prepared exact pinned SMS exchange CANDIDATE; native tests required")

if __name__=="__main__":main()
