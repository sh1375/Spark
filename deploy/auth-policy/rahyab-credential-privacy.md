# Rahyab settings credential privacy (ASVS 15.3.1)
The existing Rahyab admin Edge authorization remains unchanged. The settings
read and save responses expose only short code, endpoint, activation state and
credential-presence flags. Blank credentials preserve stored secrets; explicit
clear is required to remove one. Backend use of secrets remains server-side.

## Deployment and verification
1. Run `psql -X -v ON_ERROR_STOP=1 -f tests/database/rahyabSettingsPrivileges.sql`
   against the approved database as migration owner. The test only checks
   privileges, reads zero rows, and rolls back all ACL changes.
2. Save an audited schema/ACL backup of **only** `public.rahyab_settings` table
   and column grants using the organization's normal backup mechanism. Do not
   export or log credential values.
3. Deploy matching frontend + Edge changes first; verify the existing authorized
   settings panel and server-only service role remain functional. Do not submit a
   setting mutation or send an SMS to real recipients just to verify deployment.
4. Apply migration `20261225043500_rahyab_settings_private_read.sql` once,
   through the normal transactional migration process. It atomically revokes
   SELECT only from browser roles and PUBLIC, checks the effective privileges
   (including inherited access) and refuses success if service_role loses SELECT.
5. Confirm authorized settings read has presence flags only; unauthorized
   and anonymous direct SQL/REST reads must fail. Confirm existing SMS
   functionality via a disposable test identity/approved test fixture.

A failed migration rolls back its changes. If a rollback after successful
deployment is genuinely required, restore exactly the audited pre-change table
and column ACLs under the change-control process. Do **not** indiscriminately
restore table-wide SELECT. Prefer reverting the application only while retaining
the stricter ACL if authorized API flows continue to work.

No privileges outside `rahyab_settings` are changed. This does not certify
other credential tables, security-definer RPCs or privileged backup access.
