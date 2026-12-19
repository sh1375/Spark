# Recovering the only active Security Admin

Use this route only when that administrator loses access to their Authenticator.
It cannot display or recover an existing QR code or key, grant a role, turn off
MFA, unlock a suspended account, or reset accounts belonging to ordinary users.

## Prerequisites

- Updated Server Manager, the console recovery migration applied after the
  existing Security Admin TOTP migration, and the matching `unified-recovery`
  Edge function deployed to the same Spark installation. Apply the migration
  before deploying the Edge function. Test in an isolated installation first.
- The owner has authorized root access to the actual Spark host. The command
  checks the local Docker socket and the database container's Compose path.
- The account is the only active Security Admin and has a verified recovery
  phone. Unified password recovery and its SMS delivery must already work.
  If that second proof is unavailable, the console fails closed. Arrange and
  test a backup Security Admin before a lockout; this tool does not silently
  replace the fallback.

## Procedure

1. Independently verify the identity of the locked-out administrator. Have
   them finish **Forgot password** using their verified phone and set a new
   password themselves. Do not collect their password or code.
2. Within ten minutes, open **Security → Security Admin — Emergency
   Authenticator recovery** in the local Server Manager. Confirm the deployment,
   exact username, audit reason, and the displayed confirmation phrase.
3. After the reset commits, the owner signs in with the new password and enrolls
   a fresh Authenticator. Old sessions and old TOTP factors are revoked;
   access must remain restricted until the new factor is verified.

The receipt is private, time-limited, account-bound and consumed in the same
transaction as the reset and audit record. An intervening change to the Auth
account invalidates it. If the console cannot confirm success, inspect audit
and account status before attempting again. Disabling the menu or reverting
the release cannot restore a revoked key; use fresh enrollment, not restoration
of old credentials.

To test the SQL contract locally, run `psql -f tests/database/consoleSecurityAdminRecovery.sql`
against a new disposable PostgreSQL database as its owner (`postgres`).
The fixture stubs the upstream recovery finalizer and scheduler; it does not
test live SMS, actual GoTrue enrollment, or the real deployment.
