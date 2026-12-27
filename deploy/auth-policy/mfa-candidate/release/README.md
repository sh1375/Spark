# Staged ASVS 7.2.4 native generation cutover candidate (not deploy-ready)

This is a release SQL candidate, deliberately outside `supabase/migrations`
until Manager supports the coordinated native Auth/DB/Edge/Frontend cutover.
It does not replace any historical migration or any of the 13 canonical
definitions. It adds one proof table, one nullable grant generation column,
two role-isolated RPCs, updates the existing session guard and the login SMS
grant predicate, and removes direct service-role use of old OTP consume.
The OTP consume function itself is unchanged, with exact byte fingerprint
verified before and after the migration.

## Prerequisites and validation

- Fresh isolated native PostgreSQL/Auth/REST integration must pass with the
  same immutable candidate image, and all 17 exact reviewed inputs restored.
  Include password reauthentication, native SMS/MFA generation and old
  credentials on Edge, Storage and Realtime established sockets.
- Keep this SQL staged: no public ingress/Auth traffic while deploying the
  native image (which creates its own generation column) and updating SQL.
  Public traffic must not issue generation>0 before the complete cutover.
- Review tested backup/restore and immutable image attestations. Confirm
  app ingress routes including the same-origin `/auth/v1/spark/sms-mfa-exchange`.
- Check actual owner and search_path metadata; this candidate fails closed if
  the migration role does not own all three changed/wrapped security-definer
  routines or the prior PostgREST hook is missing.
- Run in one transaction. Explicit session-local cutover setting is a
  procedural gate, not permission escalation. Do not mark the release applied
  if any precondition fails. Never loosen fingerprints to work around errors.
- Example for fresh disposable acceptance only, after setting up the reviewed
  definitions and native generation column (do not use current production DB):
  `psql -X --single-transaction -v ON_ERROR_STOP=1 -c "SET LOCAL spark.mfa_generation_cutover='approved'" -f 20261226190000_native_mfa_generation_cutover.sql`.
- Raw SHA from eight production-approved definitions (seven canonical and one OTP consume) is accepted only with
  both exact raw and old normalized SHA matching; all other functions are
  exact LF SHA only until further reviewed raw evidence. Pre/post verifies byte
  preservation; no source export is included.

## Batch application/operational work left

1. Final generation-aware native image must incorporate password reauth
   decision and be pinned by digest in `deploy/auth-policy/build.sh`,
   `configure.py`, Manager Online/Airgap, Supabase release finalize and bundle
   references. Keep old policy1 immutable; never overwrite its tag.
2. Publish `custom-mfa/index.ts`, `customMfaService.ts`,
   `smsExchangeClient.ts`, `SmsMfaChallengeGate.tsx` together with the SQL
   and native issuer. Verify all SMS login/enrollment/switch call sites use
   native exchange and don't declare success before setSession succeeds.
   Confirm app updates Auth state and Realtime gets new token rather than
   retaining previous-generation websocket credentials.
3. Audit all protected Edge service-role pathways for current native session
   validation (e.g. actual `auth.getUser(token)`), not local JWT signature alone.
   Require same generation on actual Storage/REST/Realtime frame guard,
   gateway and any bypass paths. Do not change business authorization.
4. Confirm gateway forwarding and route protection for exact native exchange
   endpoint without opening arbitrary Auth paths. Verify client CORS, redaction
   and no cache; user-visible interrupted exchange requires fresh login/OTP.
5. Rollout order: close ingress, start pinned native issuer with no public
   traffic, verify generation column and zero issuance, apply release SQL,
   align Edge/Frontend and route, reload PostgREST schema/config, run synthetic
   acceptance, then reopen. Existing SMS grants remain NULL and will require
   MFA again; no automatic grant promotion.
6. Rollback before issuance: roll back the single SQL transaction and restore
   previous tested artifacts according to documented maintenance procedure.
   After issuance, never downgrade to a guard/issuer that ignores generation:
   existing generations must remain enforced under a generation-aware rollback
   artifact. Keep ingress closed if only old policy1 is available until an
   explicitly approved revocation/recovery plan is completed. No automatic
   destructive rollback or global user/session changes are included.

Native full-stack and staged SQL runtime acceptance are pending. This branch is
not an assertion that ASVS 7.2.4 is passed in production.
