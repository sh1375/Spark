# Native file-policy DDL acceptance (no user data)
 
Based on the previously successful isolated native attachment bootstrap, but stops before Edge, scanner, signup/session/HTTP file flow. The source schema-only export must be reviewed and private (directory mode 700), with `app-schema.dump`, `extensions.sql`, `native-policies.sql`. No TABLE DATA, SEQUENCE SET, large objects or source object bytes allowed. The only possible source bucket metadata INSERT lines are stripped; fixture seeds exactly two synthetic private NULL policy buckets. Portal bucket starts absent. Native PG/Storage plus Auth/REST/Realtime service startup is retained only because the full application DDL references native auth/storage/realtime tables/functions; no user signup/auth/session access or tenant data is copied. Startup health endpoints only (Realtime uses fixture service JWT to initialize native tenant schema, not a real user). No Edge/Scanner or external pulls. All ports internal, fixture credentials random, named volumes and network unique/labelled.

Run from exact candidate checkout with pinned locally available images (replace Auth/REST/Realtime/Python tags only with the approved locally present equivalents):
```sh
bash tests/audit/file_migration_native.sh \
  supabase/postgres:17.6.1.136 supabase/storage-api:v1.98.7 \
  spark-gotrue:2.198.0-policy1 postgrest/postgrest:v14.18 \
  supabase/realtime:v2.174.6 spark-scanner-local:v3 \
  /protected/schema-only-dir
```
If older schema lacks a required function, script reports BLOCKED and requires actual historical prerequisite DDL rather than manufacturing a stub. It applies the exact three candidate SQL files in one transaction, verifies native Storage bucket sizes/MIME/private/public expectations, preservation of existing policies, restrictive RLS, exact helper attributes/effective ACL, zero user/object rows, then explicitly rolls back and verifies all new DDL/bucket settings disappeared. Cleanup removes only labeled disposable objects. No source or production container is contacted. Expected markers: FILE_DDL_BUCKET_POLICY_FUNCTION_ACL_PASS, FILE_DDL_TRANSACTION_ROLLBACK_PASS and FILE_DDL_NATIVE_ACCEPTANCE_PASS. This verifies DDL/ACL shape and transaction rollback only, not behavioral auth, scanner or browser file transfers; those cannot be marked PASS by this harness.
