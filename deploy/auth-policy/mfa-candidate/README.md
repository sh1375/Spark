# TOTP authentication generation candidate — NOT deployable

This branch is separate from main. This is a partial native-auth implementation
of ASVS 7.2.4 for native MFA verification only. **Custom SMS MFA still requires
native one-time proof exchange and generation-bound grants. Do not deploy the
candidate image, migration or guard to production.** Retain the current image.

Native source: exact v2.200.0 commit 2732acc2ae3ded09b71f5964decc631b8a2fe6bb,
with existing offline password-policy patch. The candidate adds:

- Native session generation database column, nonnegative bigint default zero;
  signed access-token claim spark_auth_generation, enforced in GoTrue when
  retrieving the native session; hook output cannot replace the issuer-owned claim.
- Successful native MFA locks the same native session, checks previous
  generation again, increments it, rotates the **HMAC refresh signing key**
  and resets counter, issues a newly signed JWT and HMAC refresh token in the
  same transaction. Old encoded refresh tokens cannot be verified against the
  new key even within ordinary concurrent refresh reuse grace. Old legacy
  refresh tokens are rejected by native lookup when generation > 0. No arbitrary
  real session/user/global policy changes.
- Staged test-only Spark live-session guard extends exact prior native session
  check with signed generation validation (missing claim only generation zero).
  Existing restrictive policies and Realtime RPC inherit the check; Edge still
  needs the full actual runtime acceptance. Staged SQL deliberately NOT under
  supabase/migrations, to prevent unintended Manager deployment.

## Build and isolated acceptance

```bash
bash deploy/auth-policy/mfa-candidate/build.sh
SPARK_TEST_MFA_GENERATION=1 bash deploy/auth-policy/test_session_runtime.sh \
  spark-gotrue:2.200.0-policy2-mfa-candidate postgres:17 postgrest/postgrest:v14.18 --mfa
```

Build script invokes the same pinned upstream/password blocklist preparation and
candidate patch with a distinct local image tag. Go test checks generation
validation and overflow under actual compiler. The isolated runtime uses only
generated credentials and synthetic TOTP. It verifies old access/refresh
denied, new access/refresh accepted, routine refresh generation stable, failed
OTP does not rotate, same-AAL2 second MFA rotates and invalidates former AAL2
credentials, and unrelated account stays valid. Pass marker:
NATIVE_TOTP_GENERATION_CANDIDATE_PASS.

Source anchor uniqueness was checked against the exact upstream sources;
the Python patch function was executed on those exact anchor and MFA-body
fragments, and Python synthetic regression source compiled. No Go compiler or
Docker runtime was available in the branch authoring environment, so actual
native compilation/runtime **remains unverified until the above run succeeds**.
Do not declare ASVS 7.2.4 PASS even if TOTP candidate passes; add SMS proof
exchange, generation-bound grants, full native/Edge/Storage/Realtime integration,
upgrade and rollback tests before deployment.

No fallback to old native image once sessions are upgraded unless the old image
is patched to enforce generation; downgrade otherwise permits superseded JWTs.
Any future coordinated rollout must fail closed while issuer and backend
validators are mixed.

## 2.200.0 candidate rebase (2026-12-26)
Rebased on Spark main 4454e85 with pin 2732acc2ae3ded09b71f5964decc631b8a2fe6bb, verified all eleven reviewed anchor strings against the exact upstream source. No 2.200.0 compiler or native runtime result is claimed by this rebase. Candidate is not deployable until isolated canonical FULL and all native, Edge, Storage and Realtime acceptance checks succeed. Retain the current production version. Earlier source/runtime observations were on 2.198.0 and are not acceptance evidence for this version.
