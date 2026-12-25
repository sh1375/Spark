# Restoring messaging backups

Conversation last_message_text and channel last_message_preview are derived caches, not source messages. Legacy backups can contain unmasked confidential bodies in these fields. Restore discards these two cached text fields before upsert so older backups cannot overwrite safe previews. Actual chat/channel message bodies, IDs, attachments and metadata remain unchanged by this sanitization.

A full restore which inserts messages regenerates preview text through the database message triggers. A partial parent-table-only restore, or an upsert that updates existing messages without insertion, can leave the preview empty or stale until the next message trigger, but the actual messages are preserved. Do not copy cached text from a legacy backup to fix this; use the underlying message records and the confidentiality-aware trigger.

Acceptance: run tests/audit/asvsRestorePreview.test.mjs with Node and tsx. The separate database trigger test verifies normal/confidential inserts, reclassification and retained message bodies.
