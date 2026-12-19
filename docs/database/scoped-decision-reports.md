# Decision report scope and exports

- `mine` is the same primary-owner dataset as «مصوبات من»; the default UI uses its
  same `active` filter. Assignments from another unit are included only when
  the signed-in user is the actual primary owner, not simply because their
  minute or unit is visible.
- `trackable` means the pre-existing manager/follow-up scope, not organization-wide
  visibility. A unit, owner, follower or explicit ID can narrow, never expand, it.
  The follower filter means an authorized recorded follow-up actor. A related
  unit's read-only link is not a report assignment.
- Add the migration before deploying the frontend. The legacy report entry
  point is now personal-only and retains root rows and scoped clause search.
  Decision history uses caller row-level policies and is requested only when
  selected for an export. No new history grants are added.
- Creation dates are inclusive Tehran days, as are due-date boundaries.
  Excel exports include a separate history sheet when selected. The PDF action
  opens a formatted Persian print view; choose Save as PDF in the system
  dialog. Exports use one fresh result snapshot and reject reports over 1,000
  decisions instead of silently truncating.
- `tests/minutes/scopedDecisionReports.sql` exercises the migration against a
  disposable database with synthetic canonical scope RPCs. Acceptance on a
  complete Spark Test install: confirm exact ID/count/status parity for an
  account with four active decisions; verify disjoint responsibility/related
  units; select results across two pages; export with and without history;
  verify a manager is limited to already-trackable decisions and a revoked
  session cannot export.

The report follows the canonical getters across pages using their returned total and actual page size; server-side page caps do not truncate the decision set.

Registration date comes from `minutes_decisions.created_at` under caller RLS, or the canonical getter if it already exposes it. It is never inferred from `updated_at`. When no authorized registration date is available, the row remains visible in unfiltered results but does not match registration-date filters.
