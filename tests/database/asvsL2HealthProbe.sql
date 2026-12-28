-- Synthetic local PostgreSQL only. No production data. Roll back fixtures.
begin;
do $$ begin
  if to_regclass('public.meetings') is not null then
    raise exception 'Health fixture requires an isolated database';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
end $$;
create table public.meetings(id uuid primary key, secret_text text);
insert into public.meetings values('00000000-0000-0000-0000-000000000001','synthetic');
grant usage on schema public to anon, authenticated, service_role;
revoke all on public.meetings from public, anon, authenticated, service_role;
\ir ../../supabase/migrations/20261228094000_spark_database_health_probe.sql
do $$ begin
  assert has_function_privilege('anon','public.spark_database_health_v1()','execute'), 'probe executable by anon';
  assert not has_function_privilege('authenticated','public.spark_database_health_v1()','execute'), 'no unnecessary authenticated grant';
  assert not has_function_privilege('service_role','public.spark_database_health_v1()','execute'), 'no service grant';
  assert not has_table_privilege('anon','public.meetings','select'), 'no business table privilege';
  assert not (select prosecdef from pg_proc where oid='public.spark_database_health_v1()'::regprocedure), 'must not be SECURITY DEFINER';
end $$;
set local role anon;
do $$ begin
  assert public.spark_database_health_v1() is true, 'fixed schema is healthy';
  begin
    perform id from public.meetings;
    raise exception 'anon unexpectedly read business table';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
alter table public.meetings rename column id to missing_id;
set local role anon;
do $$ begin
  assert public.spark_database_health_v1() is false, 'missing expected schema is unhealthy';
end $$;
reset role;
rollback;
