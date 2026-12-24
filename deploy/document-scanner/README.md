# Chat and channel document rollout

This is an opt-in deployment. Keep the enabled file empty until the corresponding formats have passed acceptance in Test. A missing scanner or policy must return 503 without creating a receipt or a Storage object. No cloud scanner or document rewrite is used. Filtering active content is conservative and does not guarantee malware absence.

## Order of operations

1. Save the current frontend, Edge tree including main/browser-origins, Manager, proxy configuration and private bucket settings. Confirm Storage RLS, membership policies, user JWT, admission and linking triggers from 20261223220000_chat_attachment_admission.sql. Do not rerun an already applied migration. Reject direct inserts and overwrites in Test. Record the current limit and MIME list for rollback.
2. Install the reviewed Manager first. From older versions use the Internet Manager update action, reopen spark, then use the application update action. New versions also accept `spark --update-manager`. Airgap uses a verified offline bundle containing this revision. Set SPARK_ALLOWED_ORIGINS to exact comma-separated browser origins in trusted operator configuration. The generated file is validated separately from source comparison. Test valid, null and unknown origins before switching traffic.
3. Use the signed release workflow below. The Manager creates a private Docker network, local CA and service certificate and publishes only the public CA and endpoint into the active Edge mount. Check custom Deno HTTP client support in the installed runtime.
4. Include download-map.conf once at Nginx http scope and download-server.conf in each application and API server alongside the existing headers. Confirm X-Content-Type-Options nosniff is inherited by Storage. Add it at the same server scope if absent. Ensure no child add_header or proxy_hide_header overrides these directives. Persist includes in the site's managed overlay on rebuild. Enforce equivalent headers at the WAF and prevent direct proxy bypass. Validate nginx -t and include attachment-cutover.conf and check that previously signed documents are denied, that images still display and that unrelated responses preserve their headers. Keep the 50 MiB upload routes. Do not activate if any gateway fails these checks.
5. In Test, apply 20261223230000_chat_document_types.sql in a transaction. The new columns are nullable. The private bucket gets exactly 24 MIME values with the lower of its previous cap and 50 MiB. Deploy Edge and UI together. Apply 20261224090000_attachment_controls.sql and follow docs/attachment-security.md. Check that direct Storage reads and signed URL creation fail and authenticated Edge downloads work. Use an authorized synthetic account and an unrelated account to test membership, forwarding, message failure and cleanup. Verify the bytes before and after download in Chrome, including 50 MiB and oversized cases.
6. Promote tested formats only through a newly signed release. Keep DOC, PPT and RAR disabled until verified. Include antivirus test signatures, stale databases, engine outages and isolation failure in site acceptance. Require 503 on outage and 415 on policy rejection, with no object written.

## Intentional restrictions

Expanded data shares a 100 MiB budget, 512 entries, depth 3 and a 100x expansion check. Paths are never extracted to disk. Nested members must be supported. Single compressed streams accept UTF-8 text or TAR. CSV is UTF-8 with a consistent delimiter and no formula prefixes. External links, macros, some printer resources and embedded objects can reject otherwise valid Office files. TAR.GZ is stored as a random .tgz object. The message retains the original name. No executable format is enabled.

## Rollback

Use the emergency stop first. A scanner outage blocks new files but does not stop reads of previously verified attachments. Restore the last reviewed Edge and UI pair, origins and Manager. Restore the captured private bucket MIME list and size in an approved transaction. Retain nullable size columns, receipts, RLS and triggers. Keep download headers while any document remains accessible. Revoke access to affected documents through the approved incident procedure if needed. Do not bulk delete objects or reset accounts.

## Reproducible checks

Run tests/chat/document_parser.py with deploy/document-scanner on PYTHONPATH and test-only python-docx, python-pptx 1.0.2, xlwt, xlsxwriter, odfpy and py7zr installed alongside requirements. Run tests/chat/document_browser.py with Python Playwright, CHROME_BIN and Vite on loopback port 5144. The browser test mocks the Edge and Storage transports. It cannot certify the live proxy, TLS or RLS.

## Release trust and offline distribution (v3)

The scanner uses two independent checks. The upstream CVD signature is checked by sigtool. The organization signs a manifest containing the immutable image ID and hashes of every transported artifact. Neither key substitutes for the other. Reject schemas v1 and v2 on install and rollback. Use a higher numbered full update for older sites. Keep a second tested v3 release for rollback. Include jpg jpeg png webp gif in the signed policy after image testing.

### One-time key ceremony

On a controlled non-production signing workstation with encrypted storage, as the release custodian, create a passphrase-protected key outside all source, container and transfer directories. Enter the passphrase interactively. Back it up encrypted under dual control. Never copy the private key or passphrase to Spark, CI logs or removable release media.

```bash
umask 077
mkdir -p "$HOME/.spark-signing"
cd "$HOME/.spark-signing"
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -aes-256-cbc -out release.pem
openssl pkey -in release.pem -pubout -out scanner-release.pub
openssl pkey -pubin -in scanner-release.pub -outform DER | openssl dgst -sha256
```

Record the DER SHA-256 fingerprint in the approved key register. A different administrator obtains the public file via the trusted provisioning channel, separately confirms the fingerprint with the custodian and enrolls it once on the target. Do not accept the fingerprint or a new trust anchor from a bundle. Stop on any mismatch.

```bash
set -euo pipefail
actual=$(openssl pkey -pubin -in scanner-release.pub -outform DER | openssl dgst -sha256 -r | cut -d' ' -f1)
test "$actual" = "${APPROVED_FINGERPRINT:?independent registry value required}"
install -d -o root -g root -m 0700 /etc/spark
test ! -e /etc/spark/scanner-release.pub
install -o root -g root -m 0644 scanner-release.pub /etc/spark/scanner-release.pub
```

On compromise freeze imports, revoke the key in the register and repeat independent enrollment with change approval. Reissue recovery bundles under the new key before relying on rollback.

### Authorized connected release host

Use ClamAV 1.4.7 LTS. Obtain the official Debian package for the target architecture from the [vendor release](https://github.com/Cisco-Talos/clamav/releases/tag/clamav-1.4.7). Verify its detached signature with the independently trusted vendor keyring before admitting it to the build context as clamav-1.4.7.deb. Pin the approved SHA-256 from the release inventory. Install the same verified FreshClam and sigtool on the acquisition host. Do not fetch databases from the Spark host.

From this directory use an authorized non-root account. Keep its private cache between runs. FreshClam requests full databases. If a 403 or cooldown occurs stop, keep state, check vendor access policy and resolve with the authorized distributor. Do not rotate IPs, override user agents, rename CLDs or bypass TLS. An approved mirror operator can instead provide the three original signed CVDs. Use an accurate clock. Only main.cvd, bytecode.cvd and daily.cvd are admitted. Historical signatures have no age cutoff. Invalid or future timestamps remain blocked. Older signatures may miss new threats.

```bash
set -euo pipefail
python3 acquire.py "$HOME/.spark-cvd-cache" /release/cvd-101
docker build --build-arg BASE="debian:trixie-slim@sha256:${TRIXIE_SHA256:?}" --build-arg CLAMAV_SHA256="${CLAMAV_SHA256:?}" -t spark-scan-build:101 .
```

Transfer the reviewed image, verified CVD directory and approved policy to the non-production signing environment. The policy is a whitespace-separated lowercase suffix list. Verify image ID against the build record. Load the reviewed image locally before signing. Bundle creation requires the real offline sandbox to pass, including clean text, EICAR and CVD verification. The key stays with the custodian.

```bash
python3 bundle.py 101 spark-scan-build:101 /release/cvd-101 /release/enabled "$HOME/.spark-signing/release.pem" /release/scanner-101
```

Transfer the entire resulting directory using approved media. No downloads occur on import. Use a disposable disconnected Test VM with Docker Compose v2, systemd, OpenSSL and Python 3.10+ first. The default Docker seccomp and AppArmor profiles stay active. No nested namespaces, host sysctl changes or extra capabilities are required. The TLS gateway alone joins the internal Edge network. The worker runs with network_mode none and read-only mounts for IPC and databases, without the TLS key. Each parser and antivirus subprocess receives a further seccomp filter blocking sockets and process inspection. The worker repeats acceptance before connecting to the gateway. A failed gate leaves documents unavailable.

```bash
spark --scanner install /media/approved/scanner-101
spark --scanner health
spark --scanner update /media/approved/scanner-102
spark --scanner database /media/approved/scanner-103
spark --scanner rollback
```

The Manager's Document Scanner panel reads /var/lib/spark-scanner/incoming by default. For database updates rebuild the signed bundle on the release host with the same image ID and enabled file, verified CVDs and a higher integer version. A full update rotates the TLS certificate. Refresh signatures when available. Apply 20261224120000_clamav_no_age_limit.sql after the attachment controls migration and deploy the matching Edge and rebuilt scanner together. Normal updates cannot decrease database versions or replay a prior bundle. Explicit rollback rechecks the previous release, signature validity and health.

The service runs with no published ports on an internal network shared only with Edge. Manager waits for an actual sandboxed scan over TLS, checks the service DNS name, then switches main/scanner.json by atomic rename. State is persisted separately. If a host interruption occurs between writes the timer restores the last persisted binding. After Edge replacement the reconciliation timer reconnects the new container within about a minute. If not ready only new document scans fail closed. No scanner dependency is added to the main Supabase stack. Validate authorized upload and download in the target Edge runtime before enabling any production format. Verify the worker remains disconnected and can apply its additional seccomp filter. Never enable a bypass on failure.

## Disconnected acceptance

Use a disposable VM with no external NIC or default routes and a fresh isolated Spark Test stack. Install this Manager and pre-enroll the release public key. After checking that there is no production connectivity, run from the repository root with three increasing signed releases, the last containing only a CVD update relative to the second.

```bash
SPARK_DISPOSABLE_TEST=yes bash tests/chat/scanner_airgap.sh /media/v1 /media/v2 /media/v3
```

Exit 77 indicates unmet prerequisites. The harness changes only the disposable host. Separately test authorized Edge upload, nonmember denial and document outage alongside an image upload on the Test site.

## v3 cold-start acceptance after 57b937b

A kill after 15 CPU seconds at 973672 KiB RSS without a cgroup OOM is consistent
with the former hard CPU cap. It gives a lower bound on startup time. Measure
successful cold runs on the target hardware before promotion.

| Stage | CPU seconds per process | Wall seconds | Address space |
| --- | ---: | ---: | ---: |
| Parser | 10 | 12 | 1536 MiB |
| clamscan per invocation | 30 | 32 | 2048 MiB |

The worker runs one job at a time within 2 CPUs, 3 GiB, 64 PIDs and 128 MiB
tmpfs. A locked ZIP requires both the repacked plaintext and original envelope
to pass within 76 seconds total. IPC allows 79 seconds including transfer.
The gateway admits one active request, backlog 2, and rejects contention
with 503. A busy probe may fail. Probe timeout is 55 seconds for a real TXT scan.
Startup also runs signature verification, socket denial, clean and EICAR
tests. Compose waits up to 450 seconds for readiness. Historical signed
CVDs remain eligible. Invalid or future timestamps remain errors.

Rebuild the image, sign a higher release version and test the updated Manager,
Compose, Edge entrypoint, attachment function and Nginx templates together.
The gateway closes the client at 90 seconds after TLS. Edge allows at most
92 seconds for the scanner and 110 seconds from before claim through scanning,
leaving room under the existing 120 second database lease. The attachment
runtime uses 125 seconds and the exact Nginx route uses 130 seconds. Verify
Kong, WAF and any external proxy allow this route at least 130 seconds in Test.
Do not globally extend unrelated services. Test rollback with the previous
signed bundle and matching Edge and proxy configuration.

On a disposable Linux Docker Test host with zip, openssl, Python 3 and Compose,
from the repository root, use the reviewed local image and verified CVD directory.

    sudo bash tests/chat/scanner_docker.sh IMAGE_ID /absolute/test/cvd

No image pull, published ports or production volumes are needed. Exit 77
means infrastructure is missing. Require exit 0 and record CPU, elapsed time,
RSS and cgroup counters for representative single and double scans. Compare
p95 under load before considering a resident clamd. It could amortize engine
startup but needs a measured memory budget, private IPC, per-job cancellation,
signature reload verification and equivalent containment. No daemon is enabled.

## Internal TLS rotation

Online and Airgap use the same local Manager issuer. Updating the Manager
alone does not rotate existing certificates. Stage a higher signed release
through update (or a signed database-only update with unchanged image and
policy). Each staging directory gets its own P-256 CA and leaf. Only the
gateway mounts the leaf key. Edge receives the public CA and exact service
name. A legacy CA missing signing key usage cannot pass strict verification,
including on rollback. Keep a tested strict-compatible signed release available.

Run `python3.13 tests/chat/scanner_tls.py` with OpenSSL and Deno on PATH for
local HTTPS trust tests. Run the separate Docker acceptance above to check
real scanner readiness over both the loopback IP and Compose DNS alias.
