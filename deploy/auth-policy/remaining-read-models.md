# Remaining read model review

The following full-row reads require follow-up rather than guessing fields; this is not full ASVS certification.

- Calendar/useCalendarDataActions: calendars and all_day_events share full edit models including feature settings; inspect all Calendar child consumers with real schema before projection and ensure nested calendar subscription read matches.
- Chat/ChatConversationView: actual message list and targeted scroll-to-message inject a complete render/edit model with attachment identifiers, sender, deletion and forwarding status. Starred/reply/reaction/reminder reads are separately reduced.
- Channels/ChannelConversationView: full rendering and pinned messages share ChannelMessage type. Group task views use explicit fields. Pinned preview may narrow further after consumer typing review.
- SystemMonitoring/ChatMonitor: legacy model differs from current conversation schema; UI masks confidential content locally AFTER fetching raw bodies. This needs server-side authorization/projection enforcement, not merely a field list. Do not treat this as safe or compliant.
- TasksPage: full ActionTask edit/workflow model goes through many children, using fields not present in the stale generated schema. Keep for now, with field/consumer mapping as a follow-up.
- backup-data: deliberate full restore-compatible export after full auth, admin profile and allowlisted tables; confidential credentials remain intentionally included for recovery. Requires separate protected backup policy.

Run tests/database/asvsReadModelCatalog.sql first; any returned row means a missing field, so do not deploy until the corresponding projection is corrected. Run tests/audit/asvsReadModels.test.mjs and real browser workflows.
