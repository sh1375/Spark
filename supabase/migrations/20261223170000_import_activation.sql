-- Only newly imported accounts marked by the service-role admin API.
-- Do not depend on UI guards or mutable user_metadata.
begin;
create function auth.spark_guard_import_session() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select from auth.users u where u.id = new.user_id
             and u.raw_app_meta_data ->> 'spark_pending_activation' = 'true') then
    raise exception 'Activation required' using errcode = '28000';
  end if;
  return new;
end;
$$;
revoke all on function auth.spark_guard_import_session() from public;
create trigger spark_guard_import_session before insert on auth.sessions
for each row execute function auth.spark_guard_import_session();
commit;
