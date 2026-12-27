# Native password reauthentication candidate — no deployment

Isolated Test reproduced ASVS 7.2.4 failure after successful current-password
change: native GoTrue retained the initiating session via LogoutAllExceptMe.
The patch only marks a verified current-password or verified required nonce
on an existing non-recovery password flow. Wrong, absent or unverified proof
does not terminate sessions. Initial-password and recovery paths retain native
behavior. When a real reauthentication succeeds, the native transaction
checks the same session/generation under lock and passes a nil session ID to
existing models.User.UpdatePassword, so native Logout revokes all sessions in
the same transaction as the password and one-time-token update. There is no
frontend-only security dependency. Failed transactions are not reported as
successful password changes.

Client updateCurrentUserPassword calls the existing local session boundary
only after successful native response. That boundary unconditionally clears
browser auth/cache and disconnects Realtime, even if server logout returns
already-revoked status. A fresh login with the new password is required.

Build the separate image (never overwrite previous candidate tags):
```bash
GOPROXY=direct bash deploy/auth-policy/mfa-candidate/build_reauth.sh
```

Use the pre-existing official build/runtime image overrides on Test when
needed; native source commit and four exact source anchors are pinned.
The author checked all four anchors against exact upstream source. Compiler
and runtime still need actual Test execution.

Run the exact existing independent acceptance probe:
```bash
SPARK_TEST_MFA_GENERATION=1 SPARK_TEST_PYTHON_IMAGE=python:3.13-slim bash deploy/auth-policy/test_session_runtime.sh spark-gotrue:2.200.0-policy4-mfa-reauth-candidate postgres:17 postgrest/postgrest:v14.18 --password-reauth
```
Also rerun TOTP, exact staged canonical SMS, and native general session tests
on the new immutable image. Add required-nonce, initial-password and
recovery regression in a completely synthetic native fixture; no real user
or real OTP. No production changes or complete ASVS PASS claimed.
