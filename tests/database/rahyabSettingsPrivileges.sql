-- Run with psql as the authorized migration owner on a disposable DB or in
-- a controlled maintenance window before deploying: no rows/secrets returned,
-- and all privilege changes are rolled back. ON_ERROR_STOP is required.
\set ON_ERROR_STOP on
create temp table rahyab_acl_before as
select 'table'::text as kind, c.oid, 0::smallint as attnum, c.relacl::text as acl
  from pg_class c where c.oid='public.rahyab_settings'::regclass
union all
select 'column', a.attrelid, a.attnum, a.attacl::text from pg_attribute a
  where a.attrelid='public.rahyab_settings'::regclass and a.attnum>0 and not a.attisdropped;
begin;
\ir ../../supabase/migrations/20261225043500_rahyab_settings_private_read.sql

-- Check actual SQL permission while avoiding all record contents.
set local role authenticated;
do $$ begin
  begin
    perform username, password, token from public.rahyab_settings limit 0;
    raise exception 'authenticated unexpectedly read Rahyab credential columns';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set local role anon;
do $$ begin
  begin
    perform username, password, token from public.rahyab_settings limit 0;
    raise exception 'anon unexpectedly read Rahyab credential columns';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set local role service_role;
do $$ begin
  perform username, password, token from public.rahyab_settings limit 0;
end $$;
reset role;
rollback;

-- Rollback must restore the exact original table and column ACLs.
do $$
begin
  if exists (
    select 1 from rahyab_acl_before b
    left join pg_class c on b.kind='table' and c.oid=b.oid
    left join pg_attribute a on b.kind='column' and a.attrelid=b.oid and a.attnum=b.attnum
    where (case when b.kind='table' then c.relacl::text else a.attacl::text end)
      is distinct from b.acl
  ) then raise exception 'Rahyab ACL rollback did not restore original privileges'; end if;
end $$;
select 'RAHYAB_READ_ACL_ROLLBACK_PASS' as result;
