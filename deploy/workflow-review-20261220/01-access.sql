begin;
create or replace function public.has_management_dashboard_access_v1()
returns boolean language sql stable security definer set search_path='' as $$
 select auth.uid() is not null
   and (coalesce(auth.jwt()->>'role','')='service_role' or private.is_current_session_fully_authorized() is true)
   and exists(select from public.profiles p where p.user_id=auth.uid() and p.is_active and p.account_status='ACTIVE')
   and public._has_permission(auth.uid(),'management_dashboard') is true
$$;
revoke all on function public.has_management_dashboard_access_v1() from public,anon;
grant execute on function public.has_management_dashboard_access_v1() to authenticated, service_role;
-- A new entry point prevents older permissive installations from authorizing the new UI.
create or replace function public.has_management_dashboard_access_v2()
returns boolean language sql stable security invoker set search_path='' as $$
 select public.has_management_dashboard_access_v1() is true
$$;
revoke all on function public.has_management_dashboard_access_v2() from public,anon;
grant execute on function public.has_management_dashboard_access_v2() to authenticated;
notify pgrst,'reload schema';
commit;
