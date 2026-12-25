# Native JWT verification acceptance (ASVS 9.1.2, 9.1.3, 9.2.1)

These tests use newly generated signing secrets, real disposable GoTrue sessions,
and a Docker internal network. Do not pass production secret or token material.
No test token, credential, or claim value is printed. Positive controls precede
and follow negative requests; server errors and silent Realtime timeouts are not
treated as passes.

Minimum native GoTrue and PostgREST (known fixture):
```sh
bash deploy/auth-policy/test_session_runtime.sh spark-gotrue:2.198.0-policy1 postgres:17 postgrest/postgrest:v14.18 --jwt
```

Actual Storage and guarded Realtime, using exact production-pinned images
(the independent native session/Realtime acceptance is run first):
```sh
SPARK_TEST_JWT=1 bash deploy/auth-policy/test_realtime_runtime.sh spark-gotrue:2.198.0-policy1 supabase/postgres:17.6.1.136 postgrest/postgrest:v14.18 supabase/realtime:v2.174.6 supabase/storage-api:v1.98.6 denoland/deno:2.1.4
```

The acceptance includes none, bad signature, claim tampering, HS384/512 signed
by the fixture issuer (its declared issued algorithm is HS256), attacker-chosen
jwk/jku/x5u, expired exp, future nbf. A local sentinel HTTP server detects any
attempted header-controlled key fetch; no external endpoint is used. It also
reports separately how correctly signed JWTs with unrelated untrusted key-source
headers are handled: accepting a token signed with the configured trusted key
does not by itself prove the foreign key was used. A strict header allowlist
assessment also requires review of expected header handling and algorithm policy.
If a layer accepts any negative input, investigate that layer, do not claim PASS.
The script does not change application verification or production configuration.
