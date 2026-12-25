# Native attachment acceptance (ASVS 14.2.1)

Run only on a fresh isolated Supabase stack created from the deployed **schema and policies**, never a production database or dump containing actual rows. Use the same reviewed application and runtime image versions as the deployment. Historical bootstrap schema is not present in this repository; a hand-written test schema would not establish real production RLS compatibility. Obtain schema-only DDL through the authorized DBA and document any differences. The read-only catalog script `attachmentNativeCatalog.sql` reports attached policy definitions, bucket privacy/limits and the required RPC signatures, without selecting user information.

1. Create a unique internal Docker network named `spark-asvs-attachment-<suffix>` labelled `spark.asvs.fixture=1`. All services must be disposable, have that same label, no published host ports, no other connected network, no host-writable bind mounts and only matching disposable named volumes. The runner explicitly checks these conditions. No production service/credential may be reused.
2. Initialize isolated Auth, Postgres/PostgREST, Storage, Realtime, Edge and optionally the same Nginx gateway. Apply current app schema/RLS. Generate temporary test-only JWT signing material and service credentials, never reuse server keys. Prepare two synthetic active users, `spark-attachment-owner@example.invalid` and `spark-attachment-outsider@example.invalid`, with valid FULL sessions. Create a draft synthetic minute and private synthetic task accessible only to owner. No real data may be copied.
3. Save a permission-restricted fixture JSON on the test host containing `anon_key`, `service_token`, `owner_token`, `outsider_token`, `owner_id`, `outsider_id`, `minute_id`, `task_id`, optional `gateway_port` (defaults 8000), optional `origin` (must match isolated CORS allowlist), optional `enforce_cutover: true` when isolated gateway includes legacy signed-route denial. The script checks real Auth identity and FULL-session RPC state. Credentials go through stdin, not command line/logs.
4. Run `bash tests/audit/attachment_native.sh spark-asvs-attachment-<suffix> <internal-gateway-alias> <local-image-with-python3> /absolute/path/to/fixture.json`.
5. Expect `MINUTE_NATIVE_PASS` and `TASK_NATIVE_PASS`. Tests exercise actual auth checks, normal upload, multipart size mismatch, finalization, authenticated file bytes >1 MiB, and negative outsider/anonymous tests. No signed capability URL is used. If Nginx is included in the isolated gateway, the >1 MiB request also verifies its upload route. If a valid request is blocked, do not weaken RLS: inspect the catalog and fix the root policy.
6. Destroy only the temporary fixture stack/volumes and local credentials after reviewing results. A static test or a fake backend cannot replace these assertions.

## Bootstrap from local schema-only archive

The bootstrap copies only source files and known Deno dependency metadata from the three required directories, excluding environment files and unrelated routes. Inspect production main/router source locally for any embedded secrets before attempting the fixture. The scripts `attachment_extract_schema.sh` and `attachment_bootstrap.sh` automate the above when exact runtime images and source/cache are available. The read-only extractor uses an explicit live DB container ID, DB name and an existing root-private directory (mode 0700): `bash tests/audit/attachment_extract_schema.sh <DB_ID> postgres <private-dir>`. It exports only schema-only custom-format app DDL, extension definitions, native custom RLS/triggers and metadata/security limits for the two buckets. It never exports rows from app/Auth/Storage objects, passwords, JWTs or role globals. Treat DDL as confidential and review locally; hard-coded values in source are possible. No outside transfer is needed.
 
Run on the same host with fresh secrets and already-installed images: `bash tests/audit/attachment_bootstrap.sh DB_IMAGE AUTH_IMAGE REST_IMAGE STORAGE_IMAGE EDGE_IMAGE REALTIME_IMAGE PYTHON_IMAGE PRIVATE_SCHEMA_DIR REVIEWED_FUNCTIONS_DIR REVIEWED_DENO_CACHE_DIR tests/audit/attachment_fixture.sql`. The test SQL seeds the real app tables using synthetic active users, native Auth sessions, a draft minute and private task. Any schema/owner/extension/ACL/fixture incompatibility stops and must be addressed against actual catalog, never by weakening RLS or replacing policy functions with stubs. The harness does not certify external Nginx cutover; the test-only Python proxy transparently forwards requests to actual native services. Run public endpoint route regression separately.

## Verified native run on Mobinet

On 25 December 2026 the authorized Mobinet host ran the fixture harness at commit `5dc7f9f1a528de23ae1530269f2ce02ac38d96fd` in a disposable, internal-only Docker network, using the deployed schema and policies extracted in schema-only mode and the reviewed Edge source/cache. Native images used:

- PostgreSQL `supabase/postgres:17.6.1.136`
- Auth `spark-gotrue:2.198.0-policy1`
- PostgREST `postgrest/postgrest:v14.18`
- Storage `supabase/storage-api:v1.98.6`
- Realtime `supabase/realtime:v2.174.6`
- Edge `supabase/edge-runtime:v1.79.2`
- Python fixture runner `spark-scanner-local:v3`

Observed final evidence:
```text
MINUTE_NATIVE_PASS
TASK_NATIVE_PASS
LARGE_ANONYMOUS_MINUTE_TRANSPORT_503_NO_WRITES (diagnostic, not auth PASS)
ATTACH_NATIVE_EXIT=0
```

This verifies actual authorized multipart upload/finalization and authenticated download with byte equality for both minutes and tasks, including a file over 1 MiB, and actual small request auth checks for anonymous and outsider users. The large anonymous minute request was terminated by the Edge request-body transport and returned 503; service-role fixture inventory before/after proved that neither attachment metadata (including pending) nor stored objects changed. This is a separate transport diagnostic, **not** a successful 401/403 response, and it is not hidden by the successful file-transfer result. A transport-specific remediation (e.g. reject missing authorization at the public gateway before proxying; test bounded body handling separately) must not weaken authentication or consume arbitrary unauthorized bodies.

No real user/account/file data, production settings, or production service containers were changed by this native test. The internal fixture is not a test of the external Nginx route/cutover; it does not establish full ASVS Level 1 or certify all MIME formats.
