# Disposable exact SMS login proof + grant acceptance (no canonical FULL claim)

The authorized reviewed catalog export stays local; **it is not committed to
GitHub**. The extractor reads the supplied file, verifies SHA-256 of the entire
four reviewed function definitions (normalizing only line endings via Python's
text reader), emits only those functions directly to the disposable psql pipe,
and rejects missing/duplicate/drifted source. The staged migration separately
checks actual deployed body fingerprints. No real credential, account or row.

Run on the isolated Test host after preloading the candidate, PostgreSQL 17,
PostgREST and Python images. Copy the already authorized **schema-only reviewed
catalog export** to an explicit file there; do not dump/transfer user data.
Example:
```bash
SPARK_TEST_PYTHON_IMAGE=python:3.13-slim \
  bash deploy/auth-policy/mfa-candidate/test_sms_login_runtime.sh \
  spark-gotrue:2.200.0-policy3-mfa-exchange-candidate postgres:17 postgrest/postgrest:v14.18 \
  /absolute/local/reviewed/mfa-reviewed-defs.sql
```

The script verifies local images, uses --pull=never, creates an internal labeled
Docker network, publishes no host port, uses synthetic credentials and fresh
disposable PostgreSQL/Auth/REST services, and cleans exactly generated fixtures.
GoTrue logs in as the actual native role name supabase_auth_admin (non-superuser).
It loads real native migrations, actual tracked Spark live guard and staged
generation guard, the exact four reviewed login functions extracted from the
authorized catalog, and the staged proof exchange SQL. Fixture app table shapes
are limited to observed MFA columns and fields needed for login, with minimal
structural compatibility for unused enrollment/switch references. No fake OTP,
grant, permission or canonical evaluator function is introduced.

The native probe creates only synthetic users, creates real SQL OTP challenge,
tests wrong OTP/attempt increment through unchanged consume function, obtains
valid proof without old grant, verifies actual public SMS grant predicate
false/true under old/new native JWT, old access/refresh denied, wrong/foreign/
expired/replayed proof denied, exactly one concurrent exchange succeeds, new
refresh works and unrelated sessions remain intact.

Success markers:
- SMS_MFA_NATIVE_EXCHANGE_GRANT_PREDICATE_PASS
- SMS_NATIVE_LOGIN_GRANT_ONLY_COMPLETE

These are **native login/OTP/grant** acceptance, NOT complete canonical FULL
application acceptance. Full private.evaluate_current_auth_access calls a
historical legacy evaluator not available in the four functions; it is not
mocked. Production-equivalent canonical FULL, enrollment/method-switch and
complete Edge/Storage/Realtime workflow still require exact schema-only
historical definitions and native runtime integration before deployment.

Local tests: extractor matched the authorized local reviewed export and
rejected a mutated definition (actual Python); probe compiled. Docker execution
must be performed and verified on Test. Native TOTP actual Test acceptance is
separate. No production changes.

## 2.200.0 candidate rebase (2026-12-26)
Rebased on Spark main 4454e85 with pin 2732acc2ae3ded09b71f5964decc631b8a2fe6bb, verified all eleven reviewed anchor strings against the exact upstream source. No 2.200.0 compiler or native runtime result is claimed by this rebase. Candidate is not deployable until isolated canonical FULL and all native, Edge, Storage and Realtime acceptance checks succeed. Retain the current production version. Earlier source/runtime observations were on 2.198.0 and are not acceptance evidence for this version.
