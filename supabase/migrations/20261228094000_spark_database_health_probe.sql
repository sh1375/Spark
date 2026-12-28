-- Fixed schema health only; callers need no SELECT on business records.
create or replace function public.spark_database_health_v1()
returns boolean language sql stable security invoker
set search_path = ''
as $$
  select exists (
    select 1
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    join pg_catalog.pg_attribute a on a.attrelid = c.oid
    where n.nspname = 'public'
      and c.relname = 'meetings'
      and c.relkind in ('r', 'p')
      and a.attname = 'id'
      and a.attnum > 0
      and not a.attisdropped
  )
$$;
revoke all on function public.spark_database_health_v1() from public, anon, authenticated, service_role;
grant execute on function public.spark_database_health_v1() to anon;
notify pgrst, 'reload schema';
