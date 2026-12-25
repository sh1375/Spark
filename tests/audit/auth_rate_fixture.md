# Native password/OTP rate-limit evidence (ASVS 5.0.0 6.1.1 / 6.3.1)
 
Source at bc80d7d: password-login consumes `public.consume_password_login_rate_limit_v1(text,text,text,integer,integer,integer)` with method username/email/phone, 10 identifier attempts and 50 IP attempts in 900 seconds. OTP request + verify both call `public.consume_phone_otp_login_rate_limit_v2(text,text,text,integer,integer,integer)`. OTP request long 3/30/900; short 1/10 with configured resend 30–300 seconds. Verify long 10/100/900; short 5/30/60. Separate HMAC domains isolate request/verify and short/long keys. Historical migrations were not in the repository tree, so this check requires actual reviewed, schema-only native definitions; never substitute a fake function to obtain PASS.

1. On the DB owner connection to the deployed instance, review the **read-only, catalog-only** output (no user rows are requested):
   ```sh
   docker exec -i LIVE_DB_CONTAINER psql -X -U postgres -d postgres < tests/audit/auth_rate_catalog.sql
   ```
   Check both RPC definitions, exact signature/return type, table and timestamp columns, ownership/ACL, advisory locking, bounded behavior, and no externally visible or nontransactional side effects other than sequences. Record the two SHA-256 values for reviewed definitions. Keep catalog output private. If unexpected definitions, tables, triggers, privileges or missing functions, report BLOCKED rather than relaxing the test.
2. Restore the **schema only** into an internal disposable Spark fixture DB (e.g. the native attachment bootstrap's PostgreSQL image and reviewed schema source). Do not copy real users or live rows. The fixture name must match `spark-asvs-*-db`, have the verified `spark.asvs.fixture=1` label, no published ports or privileged mode, and its own internal fixture network.
3. Run while that fixture DB is running:
   ```sh
   bash tests/audit/auth_rate_fixture.sh DISPOSABLE_DB_CONTAINER PASSWORD_DEFINITION_SHA256 OTP_DEFINITION_SHA256
   ```
   The script checks fixture isolation, function hashes, exact catalog shapes and private grants before calling either native RPC. It uses unique randomly derived synthetic hex hashes, tests independent account and IP restrictions at the actual limits, confirms retry-after is bounded, confirms unrelated keys still work and ages exactly the synthetic limiter rows to verify window recovery. It checks synthetic limiter row counts; OTP denied calls must not create rows, while password limiter may record its two denied calls. It explicitly rolls back. Internal PostgreSQL sequence advances are not transactional, another reason NEVER to execute the write-testing script against production. No SMS, network requests, credentials, actual account identifiers or authenticator changes are used.

Expected markers: eight AUTH_RATE_PASS notices and AUTH_RATE_FIXTURE_ROLLBACK_PASS, all with actual evidence. Missing marker, nonzero exit, or mismatched deployed definitions means BLOCKED.

Scope limits: this checks native RPC behavior sequentially, not simultaneous attacks, direct GoTrue ingress bypass, actual trusted reverse-proxy source address derivation, account alias equivalence, recovery/registration/MFA routes, HTTP 429 mapping, or actual SMS dispatch. These still need separate synthetic end-to-end/negative evidence. Do not equate this evidence with full ASVS L1 or 6.3.1 compliance. No production changes are performed by the fixture runner.

To run the entire schema-only extraction, isolated fixture construction, test and cleanup using the observed Mobinet DB image:

```sh
bash tests/audit/auth_rate_bootstrap.sh LIVE_DB_CONTAINER supabase/postgres:17.6.1.136 PASSWORD_DEFINITION_SHA256 OTP_DEFINITION_SHA256
```

Only actual DDL is staged; the source image ID must match the pinned local image. Source functions are restored with their real owners and ACL; tables use pg_dump schema-only, including owner/grants and sequences. If any reviewer-confirmed hash is inconsistent, execution stops. No source container secrets or mounts are copied. The fixture uses independently generated credentials. `AUTH_RATE_BOOTSTRAP_PASS` is additional to the eight case markers and rollback marker.

Legacy diagnosis: append `legacy` as final argument to either runner. The three password cases verify pair/IP restrictions and window recovery while explicitly requiring and reporting the distributed identifier bypass (`PASSWORD_DISTRIBUTED_IDENTIFIER_FAIL`, `AUTH_RATE_LEGACY_GAP`). The five OTP cases still require independent caps. Legacy mode emits `AUTH_RATE_BOOTSTRAP_LEGACY_GAP_CONFIRMED`, never the post-fix bootstrap PASS marker.

To prove the guarded migration before/after in one disposable native DB, append `migrate` to the bootstrap invocation using the reviewed source hashes. The bootstrap first expects the three legacy gaps, then runs the actual migration (only in the fixture), records new SHA and requires eight positive post-migration cases. The new identifier cap is method+HMAC identifier, across IPs, with a nonextending rolling window (only admitted events recorded). Existing pair/IP restrictions and ACL remain. Existing accounts accessible through multiple aliases may have distinct method/identifier counters; canonical-account across methods requires separate safe identity-resolution design and end-to-end testing, not asserted here. Briefly quiesce in-flight old login transactions during any future coordinated deployment, and examine index build lock duration; no live deployment is authorized by this fixture.

If the reviewed source tag now points to a different local image, use the actual immutable source image ID (no pulls or retags): `dbimg=$(docker inspect -f '{{.Image}}' LIVE_DB_CONTAINER)` and pass `"$dbimg"` instead of the tag. The source configured tag must still equal `supabase/postgres:17.6.1.136`, and the local immutable image must match the running source exactly. The fixture always starts by immutable ID.

ACL restoration explicitly removes fixture-default public/anon/authenticated/service_role grants from freshly created functions before re-applying reviewed source ACL. This prevents a false failure from Supabase's native public-schema default grants; assertions still require no anon/authenticated effective execution and positive service_role execution. Any residual role mismatch reports fixture signature and boolean privilege results, not secret values.
