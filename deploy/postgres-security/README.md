# PostgreSQL same-version security candidate (linux/amd64)
Build-only recipe for the exact Supabase PostgreSQL 17.6.1.136 base verified on Test. The candidate updates signed Alpine packages through the existing base package repositories and rebuilds gosu 1.19 with Go 1.27.5. It does not update PostgreSQL's major version, configure a live cluster, start services, or publish images.

## Build
First verify the official Go builder manifest or index digest independently from the approved registry and the local image's RepoDigests. Do not use a mutable tag or local image ID. The PostgreSQL source digest was checked against the installed base and the official registry.

```bash
export BUILD_IMAGE='docker.io/library/golang:1.27.5-alpine3.24@sha256:<verified-full-digest>'
export RUNTIME_IMAGE='supabase/postgres:17.6.1.136@sha256:f371b5f3f2ac0a05703f33d6e6134515fb2498cab708fb948a0aeb7481467c00'
export OUTPUT_IMAGE='spark-postgres:17.6.1.136-sec20261226-candidate'
bash deploy/postgres-security/build.sh
```

The source revision is [gosu 1.19 commit 6456aaa](https://github.com/tianon/gosu/commit/6456aaa0f3c854d199d0f037f068eb97515b7513), resolving to Go pseudo-version `v0.0.0-20250923190938-6456aaa0f3c8`. The [Go checksum database](https://sum.golang.org/lookup/github.com/tianon/gosu@v0.0.0-20250923190938-6456aaa0f3c8) authenticates the upstream module and go.mod checksums; the Dockerfile compares them with the independently retrieved values before building. Go additionally verifies dependency checksums through its normal checksum mechanism. No checksum bypass or private package proxy is configured.

The exact build method (`CGO_ENABLED=0 GOTOOLCHAIN=local go install ...@6456aaa...`) already compiled on Test with Go 1.27.5. The recipe adds build-time provenance and smoke checks; this particular Dockerfile must be built and verified on a Docker host before relying on its output. The signed distro package repositories are live; `apk upgrade` is repeatable but not a byte-for-byte deterministic rebuild without an immutable package mirror. Retain the produced image ID, manifest, and installed package inventory as evidence.

## Acceptance (isolated Test only)
1. Record the candidate ID, `gosu --version`, build info at `/usr/local/share/spark/gosu-build-info.txt`, and exact installed package versions.
2. Rescan the image with an updated vulnerability database. Do not suppress advisories. Record severity and remediation windows separately.
3. Start the exact candidate in an isolated synthetic cluster (no production volumes). Verify PostgreSQL version, extension compatibility, backup/restore, Auth/RLS and actual API startup. Confirm gosu switches to the expected uid and no setuid/setgid bits are present.
4. Production is a separate operation: validated rollback image and backup, explicit acceptance and operator-led deployment. Do not deploy simply because this build succeeds.
