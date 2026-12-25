# ASVS v5.0.0 14.3.1 session-end cleanup

The client removes session-derived browser storage on explicit, revoked, cross-tab
and account/native-session transitions; token refresh within the same native
session does not clear UI state. Logout attempts GoTrue native revocation with
the correct scope and bounded waiting; even if this fails offline the client
clears its local auth storage and replaces the document at the public root. This
does NOT claim remote revocation when the server could not be contacted. Local
sign-out does not revoke unrelated devices. The complete document replacement
discards mounted React state, pending component caches and document-owned object
URLs. BFCache snapshots are hidden and reloaded before restoration.

Explicit removal includes selectedMinuteId, urgent/mention dismissals, current
user status, call intent, account-keyed task view and notification preferences,
opaque navigation scope, active notification account/dedup caches and existing
OS notifications. Device opt-outs migrate to a non-identifying device-wide
preference so logout does not silently re-enable notifications. Non-sensitive
theme/layout/calendar/chat appearance and explicitly opted-in pre-auth remembered
login identifier are retained; they are not authenticated session data. The
current URL/history record is sanitized, and same-account later sessions cannot
restore previous authenticated SPA history. Browsers do not provide an API to
erase arbitrary older native history entries or files already downloaded by the
user; these are not represented as deleted. Back navigation into an old SPA
entry is sanitized and cannot restore authenticated state.

The push worker uses an active-account marker and refuses unmatched or absent
account notifications. Logout clears seen IDs, closes notifications, discards
the marker and retires the device subscription; queued push payloads are bound
to their recipient. Existing installations must update both the service worker
and pwa-push-worker Edge function together; old payloads without recipient are
intentionally denied by the new browser worker.

Acceptance (synthetic only): run
node --import tsx --test tests/auth/sessionBoundary.test.ts tests/auth/sessionNotificationBoundary.test.ts tests/auth/sessionLogoutScope.test.ts
and browser integration: sign in as fixture account A, navigate to detail and
chat, write synthetic session residue, sign out with network online and offline;
inspect browser storage (never print tokens), history and visible DOM; verify
another device/session remains valid for local scope. Re-login as A and as a
different fixture account; ensure no old state restored, and positive pushes
arrive only for the active account. Simulate revocation by the canonical server
test and confirm local termination. Browser/runtime integration must be tested
before claiming ASVS compliance.
