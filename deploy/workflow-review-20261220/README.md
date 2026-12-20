# Spark workflow review — 2026-12-20

## Deployment on Test

The four scripts in this directory target an existing Spark database. Apply them separately with psql and ON_ERROR_STOP=1 on a disposable restore first. Each script has its own transaction. Preserve current function definitions and take a fresh backup before deployment. Check the installed schema and stop on mismatches. Do not replay old migration directories.

1. Run 01-access.sql before publishing the new client and management-dashboard. The updated client and Edge function require has_management_dashboard_access_v2. Check group and position grants for management_dashboard. Verify the existing management task and decision getters call the corrected v1 predicate.
2. Run 02-units.sql. Verify the sync wrapper and decision_reader_units exist and a draft with two related units survives editing. Verify membership date columns and any local restrictions on effective positions before enabling access.
3. Run 03-receipts.sql against the current SMS queue schema. Deploy send-sms with its dependencies. The owner sees log entries, queued notifications and retained attempts. The original source of a direct send timestamp is log creation. Provider delivery status is shown when recorded. Historical attempts overwritten before installation cannot be recovered. An uncertain outcome, obsolete event or multi-occurrence job is deliberately ineligible for automatic replay. There is no inferred failure for a recipient without a log or queue entry.
4. Check 04-gateway.sql against the installed authorization and session functions. It restores the atomic v2 pair only when both are absent. It leaves installed functions alone. Deploy verify-phone-login-otp-v2. Confirm reverse proxy /functions routes on the frontend origin. S1 means session creation or validation failed. S2 means gateway authorization or reconciliation failed. Use the static stage logs without recording OTP, phone or tokens.
5. Build the client using the deployment toolchain, then deploy to Test. Stop rollout on build failures or a failed acceptance check.

## Acceptance checks still required on Test

- Use two distinct users with an owner and a related position. Check before publication, after publication and after removing membership. Compare totals, overdue counts and reports before/after linking. Attempt an action through the normal application API as the viewer and confirm denial. Confirm the owner can still update.
- Check an active user without the grant, an admin without it, a permitted user and a restricted session. Test the menu, direct route, summary, decision drill-down and management task RPCs. Revoke and recheck.
- In day, three-day, four-day, work-week and week grids create 08:30–09:30 beside 08:00–10:00. Check move and resize still work.
- Use only a sandbox SMS provider. Exercise invitations, time/date/location updates, cancellation, deferred sends, rejection, delivery, transport ambiguity and concurrent retries. Verify no second provider call after success. Confirm access denial for a non-owner.
- Verify OTP request, incorrect/expired code, rate limits, valid code, session refresh, logout and failed gateway reconciliation. Inspect function logs for the reported login failure. Its live cause is unconfirmed.

## Local verification

Run `node --import tsx --test tests/app/sparkWorkflowReview.test.mjs tests/phase5/phase5PhoneOtpGatewayFlow.test.ts tests/phase5/phase5PhoneOtpVerifyEdge.test.ts`.
99 passed including eight new checks. The remaining test requires historical migration files absent in the working snapshot. The application bundled with packages externalized and the three Edge modules transpiled. Full TypeScript validation did not pass in the reconstructed local snapshot. No live database, end-to-end browser, production user or provider checks were performed.
