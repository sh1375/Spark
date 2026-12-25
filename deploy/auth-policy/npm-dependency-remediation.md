# ExcelJS dependency remediation

The currently installed ExcelJS 4.4.0 pulls unzipper 0.10.14. GitHub reviewed advisory GHSA-2756-j7rr-9464 / CVE-2026-59972 (updated Dec 11, 2026) identifies 0.12.5 as the first patched release. Scope the override to ExcelJS and retain its existing UUID override. Do not force-update unrelated packages.

Spark's actual spreadsheet entry points are user import, backup, calendar occasions, reports, tasks and decision reports. The compatibility wrapper uses Workbook.xlsx.load and writeBuffer, not disk extraction APIs. The vulnerable unzipper disk extraction helpers are not directly invoked in application source. The root npm audit nevertheless correctly flags the dependency; update it and retain workbook behavior. Browser builds may use browser-compatible ExcelJS code, but this does not remove the need to resolve the dependency finding.

Generate package-lock.json with npm in the isolated worktree; do not hand-edit package integrity or transitive resolutions. Run npm ci and npm audit --omit=dev, then node --import tsx --test tests/audit/spreadsheetDependencyCompatibility.test.mjs and Vite build. The test verifies ExcelJS actual spreadsheet import/export roundtrip with Persian strings, numbers, booleans and two sheets; it also checks the fixed lock resolution. Deployment is separate after verification.

Official advisory: https://github.com/advisories/GHSA-2756-j7rr-9464
