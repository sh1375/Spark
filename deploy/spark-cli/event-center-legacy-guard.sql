-- Read-only guard inside caller's locked transaction. Refuse uncertain
-- history instead of replacing newer event-center security definitions.
DO $event_legacy_guard$
DECLARE
 auth_registered boolean;
 context_registered boolean;
 newer_registered boolean;
 newer_objects boolean;
 auth_source_present boolean;
 context_table boolean;
 context_rpc boolean;
BEGIN
 IF to_regclass('supabase_migrations.schema_migrations') IS NULL THEN
   RAISE EXCEPTION 'EVENT_CENTER_HISTORY_UNAVAILABLE';
 END IF;
 IF to_regprocedure('public.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)') IS NULL
 OR to_regprocedure('private.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)') IS NULL THEN
   RAISE EXCEPTION 'EVENT_CENTER_BASE_REQUIRED: existing public/private RPC missing; nothing changed';
 END IF;
 SELECT EXISTS(SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261102042055'),
        EXISTS(SELECT 1 FROM supabase_migrations.schema_migrations WHERE version='20261102043627'),
        EXISTS(SELECT 1 FROM supabase_migrations.schema_migrations WHERE version IN('20261104053139','20261104060819'))
 INTO auth_registered,context_registered,newer_registered;
 newer_objects := to_regprocedure('public.get_event_center_summary_v1()') IS NOT NULL
   OR to_regprocedure('public.purge_event_center_history_v1(text)') IS NOT NULL
   OR to_regclass('private.event_center_purge_receipts') IS NOT NULL;
 SELECT EXISTS(SELECT 1 FROM pg_proc WHERE oid=to_regprocedure('private.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)')
   AND position('auth.audit_log_entries' in prosrc)>0) INTO auth_source_present;
 context_table := to_regclass('private.event_session_context') IS NOT NULL;
 context_rpc := to_regprocedure('public.record_my_session_context_v1()') IS NOT NULL;
 IF (newer_registered OR newer_objects) AND (NOT auth_registered OR NOT context_registered) THEN
   RAISE EXCEPTION 'EVENT_CENTER_NEWER_UNRECONCILED: newer definitions/history present; do not apply or invent old history';
 END IF;
 IF context_registered AND NOT auth_registered THEN
   RAISE EXCEPTION 'EVENT_CENTER_LEGACY_ORDER_UNKNOWN';
 END IF;
 IF auth_registered IS DISTINCT FROM auth_source_present THEN
   RAISE EXCEPTION 'EVENT_CENTER_AUTH_HISTORY_UNVERIFIED: installed object and migration registration disagree';
 END IF;
 IF context_registered IS DISTINCT FROM context_table OR context_registered IS DISTINCT FROM context_rpc THEN
   RAISE EXCEPTION 'EVENT_CENTER_CONTEXT_HISTORY_UNVERIFIED: installed objects and migration registration disagree';
 END IF;
END
$event_legacy_guard$;
