# Chat and channel attachment rollout

Review in isolated staging before release. Deploy the updated manager and templates, refresh the offline bundle, and coordinate the database, Edge function and UI in one maintenance window. Old clients cannot upload once admission is active. The new function requires the receipts table. Stop new sends during transition and force stale PWA clients to refresh. Roll back together after reconciling outstanding receipts. Do not remove a Storage guard while relying on it for validation.

## Decisions for the owner

- Keep chat-attachments private, 52,428,800 bytes, JPEG, PNG, GIF and WebP. This change contains no bucket update. Keep existing Storage path and conversation membership RLS, JWT, FULL access and MFA checks.
- The reviewed list in supabase/functions/_shared/chatPolicy.ts feeds both browser and server. Candidate formats for owner review are UTF-8 TXT, PCM WAV, Opus WebM and MP4 video. They stay disabled. Confirm recorder compatibility before enabling voice. PDF, Office, archives, SVG, HTML, scripts and executables remain disabled. EXE distribution requires an independent reviewed channel with signing, scanning and restricted download.
- Require an isolated scanner and full parser or transcoder before widening the list. Current checks inspect container structure and signatures. They cannot rule out every polyglot, dangerous metadata, decompression bomb or malicious payload. Validate image decoding limits in staging. Serve downloads with nosniff, restrictive content disposition and short-lived links.
- Check every upstream WAF, ingress and gateway for the exact Storage and chat-attachment-upload paths. Use raw bodies for the 50 MiB limit. Multipart framing consumes extra bytes. Test the effective Edge memory and timeout at concurrency before rollout.

## Verification

1. Review the migration with the Storage owner, especially trigger compatibility with the deployed storage.objects.owner_id, immutable update policy, and existing insert/read policies. Exercise actual Storage preflight, upload, read, sign, forward and delete as two independent users. Verify direct uploads fail. No production authorization is implied.
2. Exercise small, 1,663,789-byte and 50 MiB valid images, over-limit, forged types, and rejected extensions. Test the HTTPS site, WAF HTTP upstream and API alias. Check old and new Nginx files with nginx -t before reload.
3. Check both message tables and voice paths. On a failed insert, the client requests cancellation. A successful message transaction marks the receipt attached. Only server-reserved paths in pending states can be claimed for removal. A lost response after commit must leave the file intact. After an interrupted upload, a later validated upload retries up to three abandoned receipts older than one hour. This is opportunistic. Monitor outstanding receipts and failed deletes, including quiet installations without subsequent uploads. Retain attached receipts for forwarding and investigate prolonged backlog. Never directly delete Storage metadata.
4. Run node --import tsx --test tests/chat/*.test.mjs tests/chat/*.test.ts and python3 tests/chat/storageProxy.test.py with NGINX_TEST_BIN set to an isolated Nginx binary. Run tests/sql/chatAttachmentAdmission.sql only against an empty disposable test database.
