-- V15.3.1: Rahyab settings are now read exclusively by the existing
-- authenticated admin Edge handler, which uses service_role. Keep the table
-- private from browser roles; no change to any other ACL, RLS policy, or table.
do $$
declare
  target oid := to_regclass('public.rahyab_settings');
  cols text;
  col record;
begin
  if target is null then
    raise exception 'Rahyab settings table missing; verify database foundation';
  end if;
  select string_agg(quote_ident(attname), ', ' order by attnum)
    into cols
    from pg_attribute
    where attrelid = target and attnum > 0 and not attisdropped;
  if cols is null then
    raise exception 'Rahyab settings columns missing';
  end if;

  -- Table-level SELECT and explicit column grants are both removed, including
  -- PUBLIC. Do not remove INSERT/UPDATE/DELETE or modify any role memberships.
  revoke select on table public.rahyab_settings from public, anon, authenticated;
  execute format('revoke select (%s) on table public.rahyab_settings from public, anon, authenticated', cols);

  -- Refuse the migration if SELECT is inherited via another role rather than
  -- broadening the revocation to other role memberships.
  if has_table_privilege('anon', target, 'SELECT')
     or has_table_privilege('authenticated', target, 'SELECT')
     or not has_table_privilege('service_role', target, 'SELECT') then
    raise exception 'Rahyab settings table privilege verification failed';
  end if;
  for col in select attnum from pg_attribute
      where attrelid = target and attnum > 0 and not attisdropped loop
    if has_column_privilege('anon', target, col.attnum, 'SELECT')
       or has_column_privilege('authenticated', target, col.attnum, 'SELECT')
       or not has_column_privilege('service_role', target, col.attnum, 'SELECT') then
      raise exception 'Rahyab settings column privilege verification failed';
    end if;
  end loop;
end
$$;
notify pgrst, 'reload schema';
