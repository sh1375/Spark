# ASVS v5.0.0 – cryptography and service configuration

Scope: Spark application source and manager, not a deployment verification. The
pinned references are [V11](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x20-V11-Cryptography.md),
[V12](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x21-V12-Secure-Communication.md)
and [V13](https://github.com/OWASP/ASVS/blob/v5.0.0/5.0/en/0x22-V13-Configuration.md).

## Inventory and migration (V11.1.3, V11.1.4)

Use the source-only `deploy/spark-cli/security/crypto_inventory.py` from the
release checkout to discover cryptographic operations. It records revision,
candidate paths and operation families without emitting any matching source
lines or configured values. A maintainer reviews candidates and records the
actual algorithm, scope, implementation, key identifier (never the key),
permitted data, owner and expiry. Include installed component configuration,
vendor services, CA certificates and infrastructure in the final inventory.
Repeat on security releases and on dependency or transport changes.

Initial source inventory, not evidence about installed systems:

| Family | Source / ownership boundary | Migration approach |
|---|---|---|
| Message authentication | `supabase/functions/_shared/crypto.ts`; individual application service | Version protocol, keep a limited verification overlap, retire old keys after callers switch. Never reuse as a data-encryption key. |
| Application encryption and approved randomness | Inventory source candidates; platform crypto provider | Store algorithm and key identifier with encrypted records. Support reading previous versions until authorised re-encryption is complete; write only current versions. |
| Supabase signing and encryption credentials | `deploy/spark-cli/secrets/models.py`, upstream-generated keys; database/auth platform | Upgrade provider and support old public verification keys during token lifetime. Rotate encryption keys only with documented data-migration/restore procedure. |
| TLS certificate and private key | `deploy/spark-cli/roles/reverse_proxy/tls.py` and deployment-specific PKI | Replace endpoint-specific certificate and rotate its private key through the CA workflow; trust replacement CA before retiring old CA only during coordinated overlap. |
| Per-service trust/credentials | `supabase/functions/_shared/scopedAuthDb.ts`; service-scoped deployment | Preserve separate roles and trust roots; do not broaden service permissions during rotation. |

For a future change in cryptographic standards (including post-quantum),
review the platform vendor's supported, approved algorithms, update the inventory
and compatibility boundaries, implement versioned formats and controlled dual
verification/decryption, then retire previous keys after explicit migration and
rollback checks. Do not select experimental algorithms or silently enable a
fallback. No PQC capability is asserted in this source-only package.

## Resource management (V13.1.2, V13.1.3, V13.2.6)

| Source boundary | Existing or implemented bounds | Failure behaviour |
|---|---|---|
| Manager secret store | 1 MiB maximum file size; one exclusive writer; 30-second lock wait | File or lock refusal, no partial write; atomic replacement after fsync. |
| Upstream secret generation | Each upstream subprocess: 120 seconds; private temporary directory and restricted intermediate file | Abort on timeout or command error; temporary directory cleaned by the context manager. No automatic retry. |
| Scoped auth database client | Per-client pool max 1; connect timeout 5 seconds; idle timeout 20 seconds | Strict scoped configuration when required; no implicit downgrade. Aggregate connection limits depend on worker and database deployment sizing. |
| Static deployment manager | Nginx validation 30 seconds; active check 15 seconds; reload 30 seconds | Abort invalid configuration or failed reload. |

These entries are not a complete service catalogue. Service owners must specify
aggregate limits, timeouts, retries, release/backpressure and failure policy for
PostgREST, storage, realtime, Edge workers, SMS/messenger providers, external SSO,
monitoring and other enabled integrations. Changes must be coordinated with their
service owners; use no unrestricted retries for synchronous requests.

## Critical secret lifecycle (V13.1.4, V13.3.4)

The following review/target cryptoperiods are a proposed starting policy, not an
activated automatic rotation job. Operator and bank security approval is needed
for actual schedule, vendor compatibility, rollover and rollback.

| Secret category | Proposed review/rotation trigger |
|---|---|
| TLS endpoint key/certificate, service certificates and trust roots | Monitor expiry; renew endpoint certificate before expiry; rotate private material on compromise or certification-policy cycle. Trust roots follow approved CA policy. |
| Session/signing keys, integration OAuth/SMS/webhook credentials | Review quarterly; use provider-approved rollover and immediately revoke compromised credentials. |
| Database credentials and symmetric encryption keys | Review quarterly; provision new key identity and schedule coordinated rotation, migration and restoration. |
| Recovery/bootstrap and privileged administrative secrets | Replace on role handover, compromise or designated policy cycle; expire temporary bootstrap credentials after use. |

Secret values must remain outside source and public build artifacts. Never
automate replacement without handling existing encrypted data, dependent clients,
safe overlap, and recovery. Hardware-backed custody is a separate infrastructure
requirement, not provided by the local file-secret boundary.

## Infrastructure and outstanding constraints

- V12.1.4: publicly trusted certificates and revocation behaviour must be
  configured by the certificate/termination owner (including OCSP where
  applicable); do not force OCSP in an isolated network that cannot reach the
  issuer. An approved offline revocation mechanism is required there.
- V12.1.5: ECH requires suitable terminating TLS implementation, client support
  and corresponding service DNS configuration. This package does not claim
  ECH or alter bank-managed DNS or TLS.
- V12.3.5: complete endpoint-authenticated internal transport requires per-service
  PKI/strong authentication and coordinated certificate lifecycle at both ends.
  Server-authenticated TLS alone is not evidence that every service uses mTLS.
- V11.7.1 and V13.3.1/13.3.3: full memory encryption and hardware-backed,
  isolated cryptographic operations depend on supported hardware and deployment
  integration. Source buffer minimisation and filesystem permissions are
  complementary measures, not substitutes.
- V13.4.7: split application builds reject unsupported extensions, hidden files
  and symbolic links in the browser document root. This is complementary to a
  web-tier extension allowlist; every deployment path must enforce the latter.
- Do not interpret implementation of a single boundary as completion of a
  system-wide control. This package leaves existing operator-managed services,
  scanner configuration and bank dependencies unchanged.
