# Chat and channel document rollout

This is an opt-in deployment. Keep the enabled file empty until the corresponding formats have passed acceptance in Test. A missing scanner or policy must return 503 without creating a receipt or a Storage object. No cloud scanner or document rewrite is used. Filtering active content is conservative and does not guarantee malware absence.

## Order of operations

1. Save the current frontend, Edge tree including main/browser-origins, Manager, proxy configuration and private bucket settings. Confirm Storage RLS, membership policies, user JWT, admission and linking triggers from 20261223220000_chat_attachment_admission.sql. Do not rerun an already applied migration. Reject direct inserts and overwrites in Test. Record the current limit and MIME list for rollback.
2. Install the reviewed Manager first. From older versions use the Internet Manager update action, reopen spark, then use the application update action. New versions also accept `spark --update-manager`. Airgap uses a verified offline bundle containing this revision. Set SPARK_ALLOWED_ORIGINS to exact comma-separated browser origins in trusted operator configuration. The generated file is validated separately from source comparison. Test valid, null and unknown origins before switching traffic.
3. Use the signed release workflow below. The Manager creates a private Docker network, local CA and service certificate and publishes only the public CA and endpoint into the active Edge mount. Check custom Deno HTTP client support in the installed runtime.
4. Include download-map.conf once at Nginx http scope and download-server.conf in each application and API server alongside the existing headers. Confirm X-Content-Type-Options nosniff is inherited by Storage. Add it at the same server scope if absent. Ensure no child add_header or proxy_hide_header overrides these directives. Persist includes in the site's managed overlay on rebuild. Enforce equivalent headers at the WAF and prevent direct proxy bypass. Validate nginx -t and check that a signed document returns one attachment disposition even with download removed, that images still display and that unrelated responses preserve their headers. Keep the 50 MiB upload routes. Do not activate if any gateway fails these checks.
5. In Test, apply 20261223230000_chat_document_types.sql in a transaction. The new columns are nullable. The private bucket gets exactly 24 MIME values with the lower of its previous cap and 50 MiB. Deploy Edge and UI together. Verify the SDK obtains five-minute signed downloads. Use an authorized synthetic account and an unrelated account to test membership, forwarding, message failure and cleanup. Verify the bytes before and after download in Chrome, including 50 MiB and oversized cases.
6. Promote tested formats only through a newly signed release. Keep DOC, PPT and RAR disabled until verified. Include antivirus test signatures, stale databases, engine outages and isolation failure in site acceptance. Require 503 on outage and 415 on policy rejection, with no object written.

## Intentional restrictions

Expanded data shares a 100 MiB budget, 512 entries, depth 3 and a 100x expansion check. Paths are never extracted to disk. Nested members must be supported. Single compressed streams accept UTF-8 text or TAR. CSV is UTF-8 with a consistent delimiter and no formula prefixes. External links, macros, some printer resources and embedded objects can reject otherwise valid Office files. TAR.GZ is stored as a random .tgz object. The message retains the original name. No executable format is enabled.

## Rollback

To disable all documents stop the scanner project or promote a signed release with an empty enabled file. Restore the last reviewed Edge and UI pair, origins and Manager. Restore the captured private bucket MIME list and size in an approved transaction. Retain nullable size columns, receipts, RLS and triggers. Keep download headers while any document remains accessible. Revoke access to affected documents through the approved incident procedure if needed. Do not bulk delete objects or reset accounts.

## Reproducible checks

Run tests/chat/document_parser.py with deploy/document-scanner on PYTHONPATH and test-only python-docx, python-pptx 1.0.2, xlwt, xlsxwriter, odfpy and py7zr installed alongside requirements. Run tests/chat/document_browser.py with Python Playwright, CHROME_BIN and Vite on loopback port 5144. The browser test mocks the Edge and Storage transports. It cannot certify the live proxy, TLS or RLS.

## Signed service release

Build on an approved connected release host in this directory. The runtime does not download anything. Pin the reviewed Debian trixie-slim digest, use a matching immutable APT snapshot or mirror if the pinned packages have rotated, and use an approved Python package mirror. Never silently substitute versions. Keep the signing private key outside the build context and the bundle. Enroll the corresponding RSA or EC public key independently at /etc/spark/scanner-release.pub on each target, root-owned and protected against modification. Protect the incoming directory and Manager source as root. The release host needs Docker, Python and OpenSSL.

```bash
set -eu
: "${TRIXIE_SHA256:?approved Debian trixie-slim digest without prefix}"
docker build --build-arg BASE="debian:trixie-slim@sha256:$TRIXIE_SHA256" -t spark-scan-build:1 .
python3 bundle.py 1 spark-scan-build:1 /release/cvd /release/enabled /secure/signing.pem /release/scanner-1
```

Obtain original vendor-signed main.cvd, daily.cvd and bytecode.cvd through the approved ClamAV distribution channel. CLD copies and renamed files are not accepted. The CVD directory must contain exactly these three files. The policy is a whitespace-separated lowercase suffix list, e.g. txt pdf zip for Test. The output directory includes the complete platform-specific Docker image (including native packages, Python environment and installed version inventories), three CVDs, policy, SHA-256 manifest and signature. Transfer the whole directory using approved media. Use the same signed directory for Online and Airgap. No private signing key travels with it.

Target prerequisites are the Spark host with Docker Engine, Compose v2 with --wait, systemd, OpenSSL, Python 3.10+, accurate clock and compatible unprivileged user namespaces for Bubblewrap under the site's container confinement. Do not disable seccomp or run privileged. If the sandbox fails, leave documents disabled. Reserve at least 3 GiB per active scanner with capacity for two during an upgrade. Retain the previous local Docker image and release directory. Do not run image pruning on rollback images.

```bash
spark --scanner install /media/approved/scanner-1
spark --scanner health
spark --scanner update /media/approved/scanner-2
spark --scanner database /media/approved/scanner-3
spark --scanner rollback
```

The Manager's Document Scanner panel reads /var/lib/spark-scanner/incoming by default. For database updates rebuild the signed bundle on the release host with the same image ID and enabled file, fresh CVDs and a higher integer version. A full update rotates the TLS certificate. Refresh signatures before seven days based on the daily CVD build timestamp. Normal updates cannot decrease database versions or replay a prior bundle. Explicit rollback rechecks the previous release, freshness and health. A stale rollback requires a newly signed release with fresh CVDs.

The service runs with no published ports on an internal network shared only with Edge. Manager waits for an actual sandboxed scan over TLS, checks the service DNS name, then switches main/scanner.json by atomic rename. State is persisted separately. If a host interruption occurs between writes the timer restores the last persisted binding. After Edge replacement the reconciliation timer reconnects the new container within about a minute. If not ready only new document scans fail closed. No scanner dependency is added to the main Supabase stack. Validate authorized upload and download in the target Edge runtime before enabling any production format. Check that the selected Docker, seccomp and AppArmor configuration permits Bubblewrap. Never enable a bypass on failure.

## Disconnected acceptance

Use a disposable VM with no external NIC or default routes and a fresh isolated Spark Test stack. Install this Manager and pre-enroll the release public key. After checking that there is no production connectivity, run from the repository root with three increasing signed releases, the last containing only a CVD update relative to the second.

```bash
SPARK_DISPOSABLE_TEST=yes bash tests/chat/scanner_airgap.sh /media/v1 /media/v2 /media/v3
```

Exit 77 indicates unmet prerequisites. The harness changes only the disposable host. Separately test authorized Edge upload, nonmember denial and document outage alongside an image upload on the Test site.
