# Native password authorization-code candidate: backend stage only

Not deployed and not sufficient to satisfy ASVS 10.4.4 by itself. Existing password login stays unchanged unless explicitly enabling the feature in an isolated test. **Do not enable on production**, do not expose these internal endpoints through Nginx/Envoy, and do not route real credentials to the candidate.

The pinned source patch preserves native credential verification, hooks, confirmation, lock and password-generation check. It creates a 120-second opaque S256 code without issuing any session. Code redemption verifies fixed client, exact callback, state, S256 verifier and the locked user's password hash generation and updated_at. Redemption locks the code row; native token issuance and consumed-state recording occur in the same outer transaction. Verified replay revokes the exact resulting native session, including refresh credentials. The ordinary native password AMR remains for Spark's canonical session and MFA checks; this is not the password OAuth grant. The legacy password grant is disabled at the native handler only when the feature flag is enabled; missing configuration fails closed.

Native credential authentication and code redemption endpoints require a dedicated internal key. They are **not intended for public browser calls**, and cannot replace the actual separate Auth-origin login UI plus trusted gateway. The gateway must continue Spark's canonical identity/rate-limit checks, perform credential verification at the Auth trust boundary, redirect only with code/state, redeem the code from the approved client, then check/authorize the native session and preserve MFA before releasing application tokens. This backend stage uses the existing native token service, including MFA generation if the separate MFA candidate is combined. No OAuth-client-scoped session is introduced.

## Build and test only on disposable host

From a clean source checkout:
```sh
work=$(mktemp -d)
git clone --depth 1 --branch v2.200.0 https://github.com/supabase/auth.git "$work/upstream"
python3 -B deploy/auth-policy/prepare_upstream.py "$work/upstream" "$PWD"
python3 -B deploy/auth-policy/native-code-candidate/prepare_native_password_code.py "$work/upstream"
docker build -f deploy/auth-policy/native-code-candidate/Dockerfile -t spark-gotrue:2.200.0-native-code-candidate "$work/upstream"
```
For combined MFA testing apply the reviewed, pinned MFA generation source patch before this candidate; inspect anchor application, re-run both test groups and all native MFA fixtures. The GoTrue default auth namespace must be auth; the candidate SQL is intentionally scoped to the Supabase self-hosted auth schema.

Set only test Auth service environment: SPARK_NATIVE_PASSWORD_CODE_ENABLED=true, SPARK_NATIVE_PASSWORD_CODE_CLIENT=spark-test-browser, SPARK_NATIVE_PASSWORD_CODE_REDIRECT=https://spark.invalid/auth/callback and SPARK_NATIVE_PASSWORD_CODE_KEY from 32 random bytes base64url without padding. Never share this key with an app client; use protected in-process/backend channel and deny ingress at the reverse proxy. The temporary test credential verification route is POST /spark/native-password/authorize with X-Spark-Native-Code-Key and JSON email or phone, password, client_id, redirect_uri, state (32 random bytes canonical base64url), code_challenge (S256), code_challenge_method=S256. Exchange is POST /spark/native-password/exchange with same internal header and JSON code, code_verifier, client_id, redirect_uri, state. Real user identities or real passwords are prohibited for test.

Required tests: feature disabled denies internal routes and old password login still works; enabled denies old password grant direct and through gateway; missing/duplicate/wrong internal key denied; invalid password/hook/banned/confirmed behavior unchanged; no tokens/session on authorization; wrong verifier/client/redirect/state fail without consumption or revocation; exact verifier issues one password-AMR native session; concurrent valid second redemption denies and revokes the original; expired code denied; intervening password or user update rejects redemption; replay with wrong verifier cannot revoke active session; correct replay invalidates prior JWT and refresh through Auth/REST/Realtime/Storage; true MFA step-up rotates and invalidates pre-MFA tokens; refresh/logout unchanged. Confirm auth code table has no grants for anon/authenticated/service_role or PUBLIC. Do not mark the candidate accepted before native fixtures and app integration are complete.

Only the isolated native backend source is added. No existing public route or UI is modified and no deployment actions are performed by this branch.
