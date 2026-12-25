# ASVS 1.2.2 focused navigation URL remediation

Source scan at bc80d7d: 641 TypeScript/JavaScript blobs retrieved without errors, 69 files containing dynamic URL sinks. The concrete findings addressed here are raw portal asset strings, unchecked external-call navigation in meeting/chat and generic incoming-call HTTPS checks, raw Telegram link navigation and Bale credential/URL shape validation, plus user-entered Markdown links.

- Portal assets are local relative paths, same-origin HTTP in airgap, or HTTPS. Legacy public Supabase portal-asset URLs still map to local Storage. Invalid values fall back rather than rendering executable schemes. Remote HTTPS logo compatibility is preserved; this does not assert an organization-specific host allowlist.
- External calls now require the same Daily tenant hostname and room naming pattern already enforced by the Edge provider integration and a single token query parameter. Other HTTPS sites cannot receive the call token.
- Messenger deep links require the configured service's exact origin and bot/start-token structure.
- Markdown allows ordinary HTTP(S) links only, rejects embedded credentials/control characters and renders invalid links as text.
- Existing direct image avatars, authorized attachment signed URLs, QR enrollment data, and local generated download/preview Blob/data URLs are distinct sinks. Local Blob/data usages are not replaced with internet-navigation validation; legitimate source-specific rendering remains. Attachment downloads already use their dedicated validator and authenticated access path. Avatar URLs are not a navigation sink; they remain a follow-up source-specific privacy/host policy review, not proof of arbitrary scripting.
- Static tel/mailto prefixes and generated Google calendar URL builders are distinct fixed-purpose paths.

Run node --import tsx --test tests/audit/asvsNavigationUrl.test.mjs plus browser call/deep-link/portal preview regression tests. This is a focused fix, not independent proof all URL sinks meet ASVS.
