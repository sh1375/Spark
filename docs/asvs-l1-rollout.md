# Spark — seven ASVS 5.0.0 L1 findings, baseline da10c1b0

Review and stage only. No permission to deploy, rotate production secrets, or modify existing accounts is implied. Keep current JWT, MFA, RPC and RLS enforcement. Verify the actual runtime image and external proxy configuration before rollout.

## 6.2.1 / 6.2.5 / 6.2.3

For self-hosted GoTrue review these settings in the Auth service, retaining a higher approved minimum. The checked-in Supabase CLI configuration does not configure the deployed container.

    GOTRUE_PASSWORD_MIN_LENGTH=8
    GOTRUE_PASSWORD_REQUIRED_CHARACTERS=
    GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD=true

Confirm support in the deployed version. SDK 2.120.1 exposes current_password. A client flag cannot enforce Auth policy. With a disposable authenticated account send direct Auth updates without current_password and with a wrong password. Both must fail and the old password must still work. Confirm a correct change, existing MFA requirements and recovery/admin flows. Only then build with VITE_AUTH_CURRENT_PASSWORD_ENFORCED=true. Otherwise ordinary password change stays blocked. Do not rely on the client flag for direct API calls.

Test seven and eight code points including Persian, whitespace, emoji, digits only and passphrases via all paths. Confirm rejection instead of silent truncation for the provider's byte limit. If a higher minimum applies, align the shared policy, CLI config and UI messages before release. Check the actual leaked/common password policy separately. No local check was found. Preserve any configured protection. Never send real credentials to an external checker.

## 6.4.1

Import with a blank password creates a random unknown Auth credential. It is never delivered. The initial credential the user receives is the on-demand, expiring recovery OTP. The user must choose a password through unified recovery. The existing challenge claim/finalize RPCs must enforce expiry, replay and concurrency. The commit lacks their historical migrations. Verify that admin-created profiles qualify for recovery and the recorded phone is independently verified. Do not enable import for unverified destinations.

Review the new auth.sessions trigger with the database owner. Apply only to an isolated staging copy after checking Auth schema permissions, backup and rollback. Validate that pending accounts cannot get a session through password, OTP, SSO or alternate APIs. Check expired, wrong and concurrently replayed recovery codes. Verify the pending flag clears only after setting the personal password, ordinary sign-in then works, and existing users remain unaffected. Inspect SMS and audit sinks for code redaction. Enable IMPORT_PHONE_ACTIVATION_READY=true only after those checks. To roll back, disable imports and maintain session denial until all pending users are reconciled. Never just remove the guard.

Existing accounts require a separate approved operation. Build a restricted candidate list from import batches, creation windows and reliable password-change audit events. Missing events do not prove default password use. Do not attempt logins or export hashes. Confirm ownership through a separate trusted channel. After approval, require recovery for affected accounts, revoke existing sessions, check anomalous access, and retain counts only. No historical account is changed here.

## 12.2.1

Inventory legacy configurations with a read-only count. Never print URLs, headers or message bodies.

    select count(*) from public.sms_providers where api_url ~* '^\s*http:';
    select count(*) from public.rahyab_settings where coalesce(soap_url,'') !~* '^\s*https://';

Request an approved HTTPS endpoint and CA chain for SOAP and REST. SOAP namespaces are identifiers. Never rewrite a live address by guessing the scheme. Use an approved TLS-capable provider if unavailable. Network calls to SMS functions also require HTTPS. Check SUPABASE_URL routing on split installations and trust the internal CA in Airgap. Verify successful staging delivery, rejection of HTTP, redirects, expired and wrong-host certificates. No live SMS was sent.

## 14.2.1

Bale documents only url for setWebhook. The gateway is an operational prerequisite. Default BALE_VERIFIED_GATEWAY is off. Do not enable it for an ordinary reverse proxy. Restrict ingress to HTTPS POST on the exact registered path /functions/v1/bale-webhook. Reject query strings before access logging. Block direct Edge access. Strip inbound X-Spark-Bale-Proof. Authenticate the source independently using provider-confirmed controls. IP filtering alone does not establish bot identity. Never inject a header for arbitrary internet requests. If verified ingress cannot be provided, keep registration off and evaluate a controlled getUpdates relay with authenticated polling and persistent update_id deduplication.

Only after independent verification may the gateway attach X-Spark-Bale-Proof over a private authenticated TLS hop. Value is lowercase hex SHA-256 of UTF-8 "spark:bale:gateway:v2:" concatenated with the trimmed server secret. Treat this value as a reusable credential. Enforce body limits, rate limits and update_id deduplication there. Suppress query strings, bot paths, authorization, proof headers and bodies in Nginx, WAF, upstream tracing and error logs. Check old log retention and restrict copies. Disable old registration, rotate the webhook secret in both stores under owner control, remove old callback URLs, enable BALE_VERIFIED_GATEWAY=true after gateway verification and register the clean URL. Confirm old proof rejection and valid delivery. Rotate the bot token separately if exposed. This is a compensating control, not a native Bale signature.

## 3.4.2

Set SPARK_ALLOWED_ORIGINS to exact comma-separated origins without trailing slash or paths. PUBLIC_API_BASE_URL must be the trusted public API base. Include actual Airgap origins. The shared boundary retains existing per-route OPTIONS and authentication. Existing phone and registration policies keep their narrower organization lists. Ensure PHONE_LOGIN_ALLOWED_ORIGINS and get_phone_auth_config agree with the intended routes. Strip untrusted forwarding headers at the proxy, supply canonical host and scheme and never append wildcard CORS headers. Test allowed, wrong scheme/port, opaque and suffix origins, OPTIONS and error responses through Nginx/WAF, plus authenticated originless worker calls and denied unauthenticated calls. Cache by Origin. No CORS permission is an authorization grant.

## Reproduce

Run npm ci, node --import tsx --test tests/audit/asvsL1.test.mjs tests/audit/adminProvisioning.test.mjs tests/audit/webhookAuthorization.test.mjs tests/bale/*.test.ts, npm run test:audit-focused, node_modules/.bin/tsc -p tsconfig.app.json --noEmit and npm run build. Check Edge with Deno and the approved JSR/npm mirror. No production secrets are needed for the unit tests.

References: https://asvs.owasp.org/downloads/ , https://docs.bale.ai/ , https://supabase.com/docs/guides/auth/password-security , https://github.com/supabase/auth/blob/master/internal/conf/configuration.go

## Universal and offline rollout after PR 43

Update the Spark Manager scripts before staging the application. An old installer cannot stage the new worker policy. Supply SPARK_ALLOWED_ORIGINS=https://shahrmeeting.ir for that site, or the approved comma-separated list for this deployment. Include scheme and non-default port. Use the same values in the installer environment and /etc/spark/functions-extra.env. Remove stale entries. The installer checks the process setting first, then functions-extra.env, then Supabase .env, then explicit phone origins. For the same-origin sentinel supply the browser list explicitly when PUBLIC_API_BASE_URL differs from the browser site. An unattended Universal install without a trusted authority must stop. Airgap may use its configured IP origin. Never derive origins from forwarding headers.

Fresh installs pass the file via Compose. Updates stage main/browser-origins on the mounted Functions tree and the router injects it at worker creation because restarting a container does not reload env_file. Rebuild the offline bundle including the new handlers. Confirm the trusted list in the mounted file and probe all seven endpoints through WAF and Nginx with approved and rejected origins. Test authenticated actions separately. For rollback restore the previous Functions tree and corresponding environment together.

The internal SMS calls now invoke the authorized handlers in process. Provider connections still require validated HTTPS. The pre-existing GoTrue-to-hook transport is separate and must be reviewed on the deployed network. Verify actual delivery with sandbox credentials, including timeouts and duplicate handling.

App-only upgrades do not modify the database or Auth service. Have the database owner review the two import migrations in timestamp order. Check migration history first. The CLI supplies the transaction wrapper for the first migration. Do not replay an already applied trigger. The second migration adds a service-only readiness probe. Keep IMPORT_PHONE_ACTIVATION_READY unset until disposable account and replay checks pass. Confirm actual Auth container policy after install or Compose repair. Require a supported image and both GOTRUE_SECURITY_UPDATE_PASSWORD_REQUIRE_CURRENT_PASSWORD=true and SPARK_CURRENT_PASSWORD_TESTED=true in the Supabase environment only after staging verifies the direct API checks above. Rebuild the frontend after any change. Never set the tested marker to bypass a failed check.
