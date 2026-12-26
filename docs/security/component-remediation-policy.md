# Spark component update and vulnerability remediation policy

**ASVS v5.0.0-15.1.1:** this document defines risk-based remediation and normal update timeframes for third-party components. It applies to Online and bank Airgap installations. Adopt the policy as a Spark release baseline; bank security authority approval and environment-specific ownership are required before declaring organizational compliance. **15.2.1 is an evidence requirement, not established by publishing this policy.**

## Scope and responsibility

Maintain an inventory tied to the exact source commit, package lock hashes, actual runtime image IDs/digests, operating-system package versions and installation profile. Include indirect dependencies, build tooling that can affect artifacts, and the software shipped in scanner packages. The release maintainer obtains/update-tests candidate versions; the installation owner applies the verified bundle; the security/risk owner assigns classification, approves exceptions and verifies deadlines. The security owner reviews the vulnerability register weekly and on each release. An isolated bank environment receives signed advisory/inventory/approved package data through the authorized transfer process, not direct Internet connectivity. No user data, passwords, private URLs or internal configuration are sent to advisory providers.

| Risk (use highest applicable class) | Initial triage / containment | Verified remediation from first known applicable finding |
|---|---:|---:|
| Confirmed exploitation, known exploited vulnerability where reachable, critical CVSS 9.0–10.0, or credible authentication/authorization bypass and remote code execution | 24 hours | 72 hours |
| High, CVSS 7.0–8.9 | 2 calendar days | 7 calendar days |
| Medium, CVSS 4.0–6.9 | 7 calendar days | 30 calendar days |
| Low, CVSS 0.1–3.9 | 14 calendar days | 90 calendar days |
| Unrated/unknown applicability or incomplete inventory | 2 calendar days | classify within 7 calendar days; thereafter the relevant deadline runs from original identification |

For active exploitation or an accessible critical issue, mitigate exposure within 24 hours (e.g. isolate affected service/feature, ingress restriction, vendor mitigation), notify security owner and prioritize update. If no approved fix exists or Airgap transfer cannot achieve deadline, escalate immediately; an exception does not make an overdue vulnerable component compliant. Track vendor-disputed advisories, distribution backports and non-reachable components with explicit technical evidence, not blanket exclusions. Review severity, attack prerequisites and actual exposure, including privileged host/container and build-time access. Evidence of a fix is the exact patched deployed version and regression/health results; downloading a patch alone is not remediation.

## Inventory and ordinary update cadence

| Component class | Evidence required at each release and weekly review | Update interval absent a security deadline |
|---|---|---|
| Web application Node/npm | `package-lock.json` (all direct/transitive, including build tools), Node/npm version, root lock hash, advisory report | Review once per month; approved routine upgrades at least quarterly |
| Avatar/worker Node/npm | `worker/package-lock.json`, shipped worker image digest, runtime package inventory, npm advisories | Monthly review; quarterly routine upgrade |
| Supabase/GoTrue, PostgreSQL, PostgREST, Storage, Realtime, Edge, Kong if installed, WAF/proxy and other Docker services | Every actual image ID, repository digest, tag, upstream version, SBOM or package inventory and vendor/distro advisories. Custom GoTrue records pinned source commit, build and base image digests | Monthly review; quarterly routine upgrade |
| Deno/Edge | actual Deno and Edge runtime versions, all npm/JSR/import transitive versions resolved by approved Deno cache/lock or offline manifest, dependency advisories; reject unknown/unpinned material | Monthly review; quarterly routine upgrade |
| Host OS, kernel, Nginx, Docker, libraries and OpenSSL | observed version/package inventory, distro security advisories and backport status; include operational proxy/WAF, not only containers | Monthly approved maintenance, critical/high deadlines override |
| Document Scanner engine and parser | signed release manifest, exact base/image digest, ClamAV engine/pinned package, `python.lock`, `system.lock`, parser libraries, upstream/distro advisories | Monthly review; quarterly routine engine/parser upgrade |
| Scanner antivirus signature database (CVD) | record actual signed database version and signature integrity, source, last manual update, and risk-owner review | **Manual, owner-selected update schedule; no calendar age cutoff, automatic stop, or automatic download/retry.** Review signature freshness during release review as informational risk and transfer only when owner authorizes; do not make a signature-age field an operational stop or automatic release failure. Engine/parser vulnerabilities still follow remediation deadlines. |

For deadline arithmetic, monthly maintenance means at most 30 calendar days and quarterly maintenance at most 90 calendar days. Record per-scope `routine_maintenance` with `completed_at` (UTC), `outcome` (`updated` or `verified_current`), and SHA-256 evidence reference. A completed review of all components confirming no approved applicable updates are available may qualify as verified current; mere advisory refresh, a planned upgrade, or a deferred available upgrade does not. The 30-day cadence applies to host OS, and the 90-day cadence to the other five scopes. Signature databases are excluded from this gate as described above.

Known vulnerabilities override ordinary review/update windows. New release must not introduce overdue fixes or depend on unsupported/EOL software absent explicitly reviewed mitigation and an approved migration plan. Upgrade compatible patches early; if a major upgrade is necessary, record migration/rollback plan and staged tests. Airgap signature/database update is a separate manual decision and does not override published component security advisories.

## Evidence and risk acceptance (15.2.1)

For each exact deployment or release candidate:

1. Generate a read-only inventory. On a connected **authorized** review host, collect advisory snapshots from npm's approved registry, official Supabase/component/vendor advisories, OS distribution security tracker, NVD and CISA KEV where applicable. Use approved offline SBOM/advisory scanner or vetted local mirror in Airgap; never bypass restrictions or send secret inventory externally. Record snapshot date, source and SHA-256. Match package *resolved* versions and image/OS packages (not Docker tag alone) against vendor fixed versions, including distro backports; record unknown versions as blocked.
2. Run root and worker npm audit (all packages, then production-only as distinct views). Record nonzero exit/report rather than treating an unavailable audit endpoint as clean. For the Deno runtime record resolved npm/JSR dependency inventory from the actual cache and approved package advisory inventory. For each container collect digest/SBOM, vendor advisory output, and package inventory; for OS capture `dpkg-query -W` or distribution equivalent. For scanner capture signed manifest and engine/lockfiles. Do not fetch updates on production automatically or scan user file contents.
3. Maintain the vulnerability register with unique advisory/component ID, installed version, first known applicable time (UTC), severity, current status, mitigation, fixed/deployed time (if any), evidence, and accountable owner. Preserve all closed issues in historical evidence. Review timestamp and advisory snapshot no older than seven calendar days at release sign-off. The verifier below validates the evidence packet and deadline arithmetic, **not** completeness/correctness of the advisories or actual installed images.
4. Before release, test the exact reviewed candidate, verify end-to-end authorization, attachment scanner safe/blocked cases, session security, migration readiness and rollback. Record deployment revision and live health. Reject missing inventory/feeds, unresolved classification, expired deadlines, or unverifiable fixes. If existing production has an overdue finding, report it and remediate per deadline; this check does not stop live services or automatically reconfigure the server.
5. Exceptions must specify component/version/advisory, risk rationale, compensating controls with independent verification, owner, security authority's explicit approval, expiry date and remediation plan. Review every seven days and at expiry. No permanent or anonymous exception. Expired exceptions trigger escalation. An accepted exception remains separately disclosed, **not** an ASVS PASS for a breached timeframe. Release and operational decisions remain with the designated risk owner.

## Reproduce

From repository root, offline inventory (no network calls, no install):

```sh
python3 tests/audit/component_review.py inventory repository-inventory.json
python3 tests/audit/component_review.py verify /approved/private-audit-evidence/review.json
python3 -m unittest discover -s tests/audit -p 'test_component_review.py'
```

Archive the inventory inside the private audit evidence directory. On an authorized connected review machine use `npm audit --json` and `npm audit --omit=dev --json` separately in root and `worker/`; capture outputs and verify status. For a live container collect only safe fields (e.g. `docker inspect --format '{{.Name}} {{.Image}}' <known-service>`), repository digests via image inspection, runtime package inventories, and OS metadata. Do not print full `docker inspect`, env files, request logs, user records or secrets. Keep evidence private. The offline gate expects all source/runtime scopes listed in its schema and refuses incomplete evidence; see `tests/audit/component_review.py`.

References: OWASP ASVS 5.0.0 chapter V15, https://owasp.org/projects/asvs/; CISA KEV https://www.cisa.gov/known-exploited-vulnerabilities-catalog; NVD https://nvd.nist.gov/ ; official vendor advisories and operating-system distro tracker for installed versions. These are source categories, not a claim that current versions have been audited.
