# SMS and Social provider secret read isolation (ASVS 15.3.1)
Credentials used by server-side providers remain in their existing tables. The
existing RLS-authorized browser editor reads only explicit metadata columns and
generated Boolean presence flags; it never receives saved API keys, usernames,
passwords, tokens, webhook secrets, Redis URLs (which may contain credentials),
or external Supabase service keys from the settings query. Blank fields on an
existing record are omitted from the update, preserving their stored value.
Optional deletion requires explicitly choosing clear. Direct writes use the
same Supabase client, RLS policy, and role as before. No new SECURITY DEFINER
function, privileged route or client access is introduced.

## Ordered deployment (do not run an old frontend against Phase 2)
1. Record approved schema/ACL backup for the two settings tables only (no
   credential values in logs). Test on a disposable DB or rollback transaction:
   `psql -X -v ON_ERROR_STOP=1 -f tests/database/providerCredentialReadAcl.sql`.
   It verifies unchanged previous DML privileges, actual browser-role denial
   of secret queries, service_role read, and exact original schema/ACL rollback.
2. Apply **only** `20261225050200_provider_credential_presence.sql` (additive
   flags). Both tables are very small configuration tables; if a lock cannot
   be obtained within five seconds the migration fails rather than waiting
   indefinitely. Reload PostgREST schema; no previous reader is disabled.
3. Deploy updated frontend and backup/restore Edge code from the same commit.
   Confirm metadata reads and role-specific access as expected; do not overwrite
   any real provider credentials just to test. Derived flags are excluded from
   browser backup and ignored by restore, including backups made during the
   transition.
4. Only then apply `20261225050300_provider_credential_read_acl.sql` via the
   normal transactional migration process. It snapshots existing effective
   metadata privileges by browser role, revokes table-wide and column grants
   from those roles and PUBLIC, regrants only previously available approved
   metadata columns, and aborts if an inherited privilege still exposes a secret
   or if service-role access is lost. No RLS, DML, or other table is changed.
5. Verify the actual deployed metadata reads through normal UI and rejection of
   direct browser REST projections containing credentials or wildcard; confirm
   service-role backend checks still work without transmitting a real message.
   Validate all writes using synthetic isolated rows/accounts, no production
   credentials disclosed.

A failed phase rolls back its own transaction. To reverse Phase 2 after success,
restore the exact pre-change ACLs only under authorized change control (restoring
prior table-wide read exposes credentials, so prefer retaining the new ACL and
rolling forward). Do not remove the metadata columns while the new UI depends
on them. The generated flags can be dropped by authorized migration rollback
after old-compatible UI is restored and only if needed. Privileged backup export
is a separate intentional workflow: it still requires pre-existing admin role
and its access/credential encryption policy is not changed here.

Provider endpoint URLs needed by editors are not reclassified or changed by
this migration; any existing secret values embedded in such URLs require a
separate configuration inventory and secure migration. The existing external
SMS/messaging transport policy remains unchanged.
