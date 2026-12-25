# HR/SSO credential read privacy

Run tests/database/hrSsoCredentialReadAcl.sql using the DB owner before either migration. It reads no row values, verifies role-specific SELECT and DML, and rolls back both migrations. Back up schema ACLs first.

1. Apply only 20261225090000 (additive flags).
2. Deploy compatible UI and backup/restore functions. Check HR settings load, metadata, configured indicators. Blank API key/client secret preserves existing secret; entering a new one replaces it. Existing direct role/RLS controls stay in force.
3. Only after compatible clients are live, apply 20261225090100, which restricts browser SELECT to previously accessible metadata.
4. Verify authenticated and anon cannot SELECT secret columns or wildcard, backend service role retains access, and settings still load. Do not write real credentials for acceptance tests.
5. Rollback ACL only via exact prior ACL under change control. Do not grant wider access as a workaround.

Complete authenticated administrator backup intentionally retains secrets needed by restore. The backup must be treated as sensitive, with restricted access and encryption at rest. Generated presence flags are excluded from backup/restore. This does not certify complete ASVS 15.3.1.
