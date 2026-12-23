-- Spark CLI owns the transaction. Only the provisioning service can probe it.
create function public.spark_import_activation_ready()
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  return exists (
    select 1 from pg_catalog.pg_trigger t
    where t.tgrelid = 'auth.sessions'::regclass
      and t.tgname = 'spark_guard_import_session'
      and t.tgfoid = pg_catalog.to_regprocedure('auth.spark_guard_import_session()')
      and t.tgenabled in ('O','A') and (t.tgtype & 7) = 7
  ) and not exists (
    select 1 from (values ('create_unified_recovery_challenge'),
      ('verify_unified_recovery_challenge'), ('claim_unified_recovery_completion'),
      ('finalize_unified_recovery_completion')) required(name)
    where not exists (
      select 1 from pg_catalog.pg_proc p where p.pronamespace='public'::regnamespace
        and p.proname=required.name and pg_catalog.has_function_privilege('service_role',p.oid,'EXECUTE')
    )
  ) and exists (
    select 1 from pg_catalog.pg_proc p where p.pronamespace='public'::regnamespace
      and p.proname in ('finalize_recovery_with_console_receipt','finalize_unified_recovery_completion_v2')
      and pg_catalog.has_function_privilege('service_role',p.oid,'EXECUTE')
  ) and exists (
    select 1 from public.auth_security_settings
    where id=1 and recovery_enabled is true and unified_recovery_enabled is true
  );
exception when undefined_table or undefined_column then
  return false;
end;
$$;
revoke all on function public.spark_import_activation_ready() from public, anon, authenticated;
grant execute on function public.spark_import_activation_ready() to service_role;
