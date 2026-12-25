# ASVS 7.2.4: native MFA token rotation remediation design

## Evidence and scope

Native pinned GoTrue TOTP acceptance produced a new AAL2 JWT but retained the
same native session ID, and the previous AAL1 access JWT and previous refresh
were accepted by the disposable native Auth/REST fixture. The previous refresh
could produce AAL2. Upstream GoTrue 2.198.0 has a refresh-counter +2 safety rule
for HMAC refresh tokens, but the legacy path swaps refresh tokens with reuse
behavior. Actual production configuration and canonical FULL access must be
validated separately. Custom SMS verification currently consumes a challenge
and grants login_mfa/sms to the old session ID; it returns no new JWT/refresh.
The canonical evaluator can consult that session-bound grant when AAL1.

## Preferred narrow design (native issuer + existing guard)

Use a per-native-session authentication generation (not a browser-generated
claim and not merely an AAL check). It is advanced atomically when the user
authenticates again or completes MFA/step-up. The native issuer mints a fresh
signed JWT carrying the new generation and returns a fresh refresh token, and
all trusted token validators compare the signed generation against the
authoritative current native-session generation.

- Native login initializes generation and signs it. Routine refresh keeps the
  authentication generation (but follows ordinary refresh-token rotation).
- TOTP verify: increment generation in the **same native transaction** as
  successful TOTP verification and refresh/access issuance; do not invalidate
  unrelated concurrent sessions. Reject refresh tokens issued before the
  transition even inside legacy refresh reuse grace. Prefer native HMAC refresh
  format with existing counter+2 behavior after testing exact configured version;
  migrate legacy tokens with a bounded, explicit policy rather than silently
  accepting pre-stepup tokens.
- SMS verify: do not activate FULL via a grant on the old token. After OTP
  validation, create a short-lived high-entropy one-time exchange proof,
  storing only its hash, bound to user/native session/current generation,
  purpose, challenge and expiration. A pinned GoTrue issuer extension consumes
  the proof under lock and atomically increments generation, rotates native
  refresh credentials, mints a new signed JWT and activates the login grant
  bound to the new generation. The original access/refresh tokens can never
  inherit the grant, and repeated/concurrent exchange attempts fail closed.
  Never rely on a plain client refresh after a grant, since an old stolen
  refresh token could race it. No access/refresh secret appears in logs.
- GoTrue authenticating middleware, PostgREST hook and RLS (including Storage),
  Edge session verification, and Realtime RPC all enforce current generation;
  the same-session old AAL2 JWT must also be rejected after a later step-up.
  Keep native session identity and existing Spark password-gateway and audit
  binding where possible; only token generation/credential replacement changes.
- Session-bound SMS grants and privileged step-up grants include generation in
  their verified scope; no accepted grant can outlive that generation.
- Rollout compatibility: existing sessions have generation 0; a missing claim
  may be tolerated only while actual native generation is 0 and the old
  compatibility policy is in effect. The first reauthentication upgrades the
  session and permanently rejects the old generation. Do not silently downgrade.
  Verify issuer, deployed backend and all routes before enabling the new path.

Alternative: atomically create a new native session and destroy old session;
this is more invasive because Spark stores native-session references and
GoTrue's refresh/MFA state references native sessions, but also acceptable when
implemented and tested with exact FK/issuer semantics. Do not implement a
client-only session replacement or SQL-generated JWT with leaked issuer secret.

## Acceptance matrix

All tests use disposable users, native TOTP fixture or synthetic SMS challenge,
real pinned GoTrue/PostgREST/Storage/Realtime/Edge and canonical FULL RPC:
1. Initial login yields authorized expected token generation; if MFA required,
   old credentials cannot access FULL.
2. Successful native TOTP step-up yields a different JWT/refresh and a new
   authoritative generation. New token can access FULL; old access and refresh
   cannot be used against ANY trusted layer. Test refresh replay immediately and
   after the ordinary reuse interval.
3. Repeated same-AAL2 step-up rotates generation again; old AAL2 access and
   refresh cannot be replayed. Failed OTP/malformed proof does not rotate.
4. SMS OTP consumption alone never grants FULL to old token. Complete exchange
   returns new native access/refresh and FULL; prior access and refresh denied
   everywhere; replayed or foreign proof rejected. Two concurrent requests have
   exactly one success. Ensure no partial grant survives a failed issuer call.
5. Established old Realtime sockets cannot read or send after generation change.
   New Realtime session operates normally; Storage/Edge and REST positive controls.
6. Other device sessions or unrelated synthetic accounts remain valid. Explicit
   logout/revocation and disabled user behavior stay intact.
7. Upgrade test legacy session, refresh-format upgrade, prior token after
   reauth, same-second reauthentication and safe rollback. No security bypass
   during partial deployments. Document session generation and token lifetime.

Implementation must be developed against the actual pinned GoTrue source and
native runtime. The current branch contains probes and this design only;
no unverified production verifier or MFA mutation is introduced.
