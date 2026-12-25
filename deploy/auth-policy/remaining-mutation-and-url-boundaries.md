# Remaining narrow ASVS 5.0.0 L1 remediation

Baseline ede2049e4a18d0dad4956a5946b5d5aeed7342b7; 741 source/Edge blobs reviewed without retrieval failure.

## 15.3.1 response minimization

Previously implicit select() mutation responses were narrowed to ID when that is all the caller used, or to the same explicit typed read model required by the local UI. Contacts, notes, tags and assistant-log updated rows are still returned with their necessary fields. The Rahyab service inbox upsert no longer requests an unused response body. Existing error/cardinality checks remain for UI mutations. Task list has an explicit edit/render projection derived from TaskCard, ActionEdit/Detail, selectors, workflows, exports, filters and capability panel; source_message_body is stored when required but has no reader in these consumers; only the source message ID is loaded. Intentional administrator backup full-table export remains restore-compatible and requires separate restricted backup policy.

Run tests/database/asvsMutationProjectionCatalog.sql read-only (zero rows required), tests/audit/asvsMutationProjections.test.mjs, and actual task create/edit/list, note, calendar/contact and messaging acceptance.

## 3.5.3 methods

send-sms and rahyab-sms shared mutation handlers now require POST before auth, preserving OPTIONS and internal POST dispatch. pwa-push-config GET still reads an already configured public key but cannot initialize keys: an unconfigured GET returns 405 before privileged client creation. POST retains existing provisioning. Other existing documented GET health and config read endpoints are not changed.

## 1.2.2 context-specific URLs

Notification desktop/worker navigation now requires a parsed same-origin HTTP(S) URL rather than origin equality alone, which accepted same-origin Blob URLs. Worker fallback remains the app root; malformed or foreign desktop destinations do not navigate. Existing relative routes remain valid. Contact mailto construction accepts one recipient and encodes the local part; injected compose query fields, extra recipients and control characters are rejected. Tel links allow one normalized number with Iranian/Arabic digits and common visual separators, not arbitrary dialing parameters. Telegram link query token is encoded at construction. Previous context-specific external calls and portal URL controls are unchanged.

Run tests/audit/asvsAdditionalMethodBoundaries.test.mjs, tests/audit/asvsAdditionalNavigationUrl.test.mjs, existing browser notification worker and endpoint auth tests, plus native app build. This focused review does not certify every API or database procedure.
