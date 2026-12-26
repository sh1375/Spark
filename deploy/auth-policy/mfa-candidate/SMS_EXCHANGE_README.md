# SMS MFA exchange candidate — DO NOT DEPLOY

Extends the native TOTP authentication-generation candidate. All parts require
coordinated native compile/build, real isolated schema-backed acceptance,
Storage/Realtime/Edge verification and rollout plan before deployment. No
automatic Spark migration has been introduced; the SQL is deliberately staged
outside supabase/migrations. Do not mix existing Edge/client with candidate Auth
or DB; candidate client rejects any successful OTP result without exchange proof.

## Mechanism

- The exact deployed OTP consume implementation is **unchanged**. New wrapper
  locks the native session/current generation, verifies OTP through that exact
  existing routine (preserving login, enrollment, switching, rate/attempt and
  audit behavior), revokes the temporary grant before the same transaction
  commits, and records one short-lived hash-only proof for this native session.
  Old direct consume RPC loses service-role EXECUTE to prevent mixed rollout.
- The generation column on SMS grants is nullable: existing legacy and temporary
  grants with NULL generation are never FULL; existing active SMS users must
  complete MFA again at coordinated cutover. No global setting changed, and
  no preexisting grant is blindly promoted to the new generation.
- Native authenticated endpoint uses raw random proof, hashes it, locks native
  session, verifies old generation and calls role-isolated proof/grant RPC in
  the same transaction; increments generation, rotates HMAC refresh signing key
  and emits new native signed credentials. Native AAL is not misrepresented;
  canonical generation-bound Spark grant makes SMS session FULL.
- Client uses same-origin authenticated native exchange and saves only newly
  issued access/refresh with Supabase setSession; no token/proof in URL or logs,
  no reporting MFA success until session is saved. Interrupted exchange is
  fail-closed and may require fresh login/OTP.
- Explicit lifecycle/role checks, one-time proof row lock, bounded lifetime,
  binding to user/sid/generation, challenge/source grant identity, active factor,
  and original grant expiry. Cross-account, peer session, stale proof, invalid
  OTP, expired proof and native exchange failures cannot grant FULL.

## Candidate build and tests (disposable only)

```bash
bash deploy/auth-policy/mfa-candidate/build_sms.sh
```

Local image tag is spark-gotrue:2.200.0-policy3-mfa-exchange-candidate. The native
build runs original password-list test, generation helper and SMS proof hashing
Go tests. Native Git SHA is pinned and router patch anchor checked.

Use a separate schema-only restored application database, seeded with wholly
synthetic users. Start candidate native Auth before staged DB generation guard
and SMS SQL; its native migration adds auth.sessions.spark_auth_generation.
Apply staged SQL through an outer transaction in the disposable DB:

1. deploy/auth-policy/mfa-candidate/live_generation_guard.sql
2. deploy/auth-policy/mfa-candidate/sms_exchange_candidate.sql
3. tests/database/asvsSmsExchangeCandidateRollback.sql (rollback-only actual
   canonical SQL proof transaction, wrong synthetic OTP, peer/replay deny,
   new generation FULL, old generation denied).
4. Only for full native acceptance: mark the **disposable** database
   `ALTER DATABASE postgres SET spark.sms_exchange_fixture='enabled';`, then
   apply deploy/auth-policy/mfa-candidate/sms_exchange_fixture_only.sql.
   Restart the disposable REST connection pool/schema cache if needed.
   Never install this test-only RPC or marker in production.

Use a Docker internal network with explicit label spark.asvs.fixture=1 and
network aliases api (native Auth port 9999) and rest (PostgREST port 3000).
Export TEST_SERVICE from the generated disposable signing secret (no live key),
then run:

```bash
bash deploy/auth-policy/mfa-candidate/run_sms_exchange_probe.sh FIXTURE_NETWORK
```

This tests real native access/refresh and canonical REST RPC with actual issued
JWTs: wrong/foreign/expired proof rejected; OTP consume alone BLOCKED; new native
AAL1 JWT generation FULL via correct grant; old access/refresh denied; proof
replay denied; routine refresh retains generation; two concurrent redeems only
one succeeds; unrelated account remains authorized. Success marker:
SMS_MFA_NATIVE_EXCHANGE_CANDIDATE_PASS.

Frontend unit tests:
```bash
node --import tsx --test tests/auth/smsExchangeClient.test.ts
```
The author ran these pure synthetic cases on actual Node 24 (3/3 passed); exact
native router patch anchor and Python probe compile checked. Native build was
blocked by official Go module retrieval HTTP 403 before compiler execution.
Native/SQL/browser integration remains unverified. Extend to real Edge OTP action,
auth-gateway deployment, old Storage object and established Realtime socket:
old token invalid everywhere after exchange, failed exchange no partial grant,
same-AAL repeat rotation and actual SMS enrollment/method-switch regression.
No production compliance claim or security fallback.

Proof cleanup occurs for superseded/expired proofs on later same-session
attempts, and native session/user deletion cascades proof rows. Review
operational expiry cleanup for dormant sessions before release. Rollback to an
issuer that ignores generation is not safe for upgraded sessions.

## 2.200.0 candidate rebase (2026-12-26)
Rebased on Spark main 4454e85 with pin 2732acc2ae3ded09b71f5964decc631b8a2fe6bb, verified all eleven reviewed anchor strings against the exact upstream source. No 2.200.0 compiler or native runtime result is claimed by this rebase. Candidate is not deployable until isolated canonical FULL and all native, Edge, Storage and Realtime acceptance checks succeed. Retain the current production version. Earlier source/runtime observations were on 2.198.0 and are not acceptance evidence for this version.
