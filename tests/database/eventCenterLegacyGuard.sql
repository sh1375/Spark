-- Run ONLY against a fresh disposable PostgreSQL DB. This fixture exercises
-- the read-only guard, never either historical migration.
\set ON_ERROR_STOP on
\if :fixture_confirmed
\else
\quit 65
\endif
BEGIN;
DO $fixture$ BEGIN
 IF current_database() !~ '^spark_asvs_event_fixture(_[a-z0-9]+)? OR
    to_regnamespace('private') IS NOT NULL OR to_regnamespace('supabase_migrations') IS NOT NULL OR
    to_regprocedure('public.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)') IS NOT NULL
 THEN RAISE EXCEPTION 'DISPOSABLE_EMPTY_EVENT_FIXTURE_REQUIRED'; END IF;
END $fixture$;
CREATE SCHEMA private;
CREATE SCHEMA supabase_migrations;
CREATE TABLE supabase_migrations.schema_migrations(version text primary key,name text);
CREATE FUNCTION public.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION private.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\echo EVENT_LEGACY_BASE_GUARD_PASS

SAVEPOINT newer;
INSERT INTO supabase_migrations.schema_migrations VALUES('20261104060819','fixture');
\set ON_ERROR_STOP off
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\if :ERROR
\echo EVENT_NEWER_HISTORY_UNRECONCILED_DENIED
\else
\quit 1
\endif
\set ON_ERROR_STOP on
ROLLBACK TO newer;

SAVEPOINT newer_object;
CREATE FUNCTION public.get_event_center_summary_v1() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
\set ON_ERROR_STOP off
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\if :ERROR
\echo EVENT_NEWER_OBJECT_WITHOUT_HISTORY_DENIED
\else
\quit 1
\endif
\set ON_ERROR_STOP on
ROLLBACK TO newer_object;

SAVEPOINT auth_drift;
CREATE OR REPLACE FUNCTION private.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('fixture','auth.audit_log_entries') $$;
\set ON_ERROR_STOP off
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\if :ERROR
\echo EVENT_UNREGISTERED_AUTH_SOURCE_DENIED
\else
\quit 1
\endif
\set ON_ERROR_STOP on
ROLLBACK TO auth_drift;

SAVEPOINT context_drift;
CREATE TABLE private.event_session_context(id integer);
\set ON_ERROR_STOP off
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\if :ERROR
\echo EVENT_UNREGISTERED_CONTEXT_DENIED
\else
\quit 1
\endif
\set ON_ERROR_STOP on
ROLLBACK TO context_drift;

-- All old registrations and matching installed markers present: guard passes;
-- the real script's psql conditional branches will skip both archived SQL files.
CREATE OR REPLACE FUNCTION private.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('fixture','auth.audit_log_entries') $$;
CREATE TABLE private.event_session_context(id integer);
CREATE FUNCTION public.record_my_session_context_v1() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
INSERT INTO supabase_migrations.schema_migrations VALUES
 ('20261102042055','fixture'),('20261102043627','fixture'),('20261104060819','fixture');
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\echo EVENT_RECORDED_LEGACY_GUARD_PASS
ROLLBACK;
 OR
    to_regnamespace('private') IS NOT NULL OR to_regnamespace('supabase_migrations') IS NOT NULL OR
    to_regprocedure('public.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)') IS NOT NULL
 THEN RAISE EXCEPTION 'DISPOSABLE_EMPTY_EVENT_FIXTURE_REQUIRED'; END IF;
END $fixture$;
CREATE SCHEMA private;
CREATE SCHEMA supabase_migrations;
CREATE TABLE supabase_migrations.schema_migrations(version text primary key,name text);
CREATE FUNCTION public.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION private.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\echo EVENT_LEGACY_BASE_GUARD_PASS

SAVEPOINT newer;
INSERT INTO supabase_migrations.schema_migrations VALUES('20261104060819','fixture');
\set ON_ERROR_STOP off
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\if :ERROR
\echo EVENT_NEWER_HISTORY_UNRECONCILED_DENIED
\else
\quit 1
\endif
\set ON_ERROR_STOP on
ROLLBACK TO newer;

SAVEPOINT newer_object;
CREATE FUNCTION public.get_event_center_summary_v1() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}'::jsonb $$;
\set ON_ERROR_STOP off
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\if :ERROR
\echo EVENT_NEWER_OBJECT_WITHOUT_HISTORY_DENIED
\else
\quit 1
\endif
\set ON_ERROR_STOP on
ROLLBACK TO newer_object;

SAVEPOINT auth_drift;
CREATE OR REPLACE FUNCTION private.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('fixture','auth.audit_log_entries') $$;
\set ON_ERROR_STOP off
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\if :ERROR
\echo EVENT_UNREGISTERED_AUTH_SOURCE_DENIED
\else
\quit 1
\endif
\set ON_ERROR_STOP on
ROLLBACK TO auth_drift;

SAVEPOINT context_drift;
CREATE TABLE private.event_session_context(id integer);
\set ON_ERROR_STOP off
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\if :ERROR
\echo EVENT_UNREGISTERED_CONTEXT_DENIED
\else
\quit 1
\endif
\set ON_ERROR_STOP on
ROLLBACK TO context_drift;

-- All old registrations and matching installed markers present: guard passes;
-- the real script's psql conditional branches will skip both archived SQL files.
CREATE OR REPLACE FUNCTION private.get_event_center_v1(timestamptz,timestamptz,text,text,text,text,timestamptz,text,integer)
 RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('fixture','auth.audit_log_entries') $$;
CREATE TABLE private.event_session_context(id integer);
CREATE FUNCTION public.record_my_session_context_v1() RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
INSERT INTO supabase_migrations.schema_migrations VALUES
 ('20261102042055','fixture'),('20261102043627','fixture'),('20261104060819','fixture');
\ir ../../deploy/spark-cli/event-center-legacy-guard.sql
\echo EVENT_RECORDED_LEGACY_GUARD_PASS
ROLLBACK;
