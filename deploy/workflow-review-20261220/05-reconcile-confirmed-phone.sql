begin;
-- Only mirror an existing confirmation. Never confirm a number, change ownership or create an identity.
create or replace function public.reconcile_confirmed_phone_v1(p_actor uuid,p_target uuid,p_phone text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  account auth.users%rowtype;
  ident auth.identities%rowtype;
  profile_phone text;
  verified boolean;
begin
  if p_phone is null or p_phone !~ '^989[0-9]{9}$' or not exists (
    select from public.profiles where user_id=p_actor and is_security_admin and is_active and account_status='ACTIVE'
  ) then return false; end if;
  select * into strict account from auth.users where id=p_target for update;
  if account.phone_confirmed_at is null or account.deleted_at is not null or account.banned_until>now()
    or nullif(account.phone_change,'') is not null
    or ltrim(account.phone,'+') is distinct from p_phone then return false; end if;
  select regexp_replace(phone,'[^0-9]','','g') into strict profile_phone from public.profiles
    where user_id=p_target and is_active and account_status='ACTIVE' for update;
  if profile_phone is null or profile_phone not in (p_phone,'00'||p_phone,substr(p_phone,3),'0'||substr(p_phone,3))
    or exists(select from auth.users where id<>p_target and ltrim(phone,'+')=p_phone)
    or exists(select from public.profiles where user_id<>p_target and right(regexp_replace(phone,'[^0-9]','','g'),10)=substr(p_phone,3))
    then return false; end if;
  select * into strict ident from auth.identities where user_id=p_target and provider='phone' for update;
  if ident.identity_data->>'sub' is distinct from p_target::text
    or ltrim(ident.identity_data->>'phone','+') is distinct from p_phone
    or coalesce(ident.identity_data->>'phone_verified','false') <> 'false'
    or exists(select from auth.identities where provider='phone' and user_id<>p_target
      and right(regexp_replace(identity_data->>'phone','[^0-9]','','g'),10)=substr(p_phone,3))
    then return false; end if;
  update auth.identities set identity_data=jsonb_set(identity_data,'{phone_verified}','true'::jsonb,true),
    updated_at=now() where id=ident.id and user_id=p_target and provider='phone';
  select (to_jsonb(s)->>'identity_phone_verified')::boolean into strict verified
    from public.get_phone_auth_identity_state_v1(p_user_id => p_target,p_expected_normalized_phone => p_phone) s;
  if verified is not true then raise exception 'PHONE_FLAG_NOT_VERIFIED'; end if;
  insert into public.audit_log(user_id,module,action,entity_name,details,severity)
    values(p_actor,'security','reconcile_confirmed_phone','user','Restored confirmed phone identity flag for '||p_target::text,'info');
  return true;
end $$;
revoke all on function public.reconcile_confirmed_phone_v1(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.reconcile_confirmed_phone_v1(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
