-- Restrict new or changed SMS-only authentication policy without silently
-- changing existing production settings or removing enrolled factors.
create or replace function private.spark_require_totp_alternative_v1()
returns trigger language plpgsql
set search_path = pg_catalog
as $$
begin
  if TG_OP = 'UPDATE' then
    if new.custom_mfa_enabled is not distinct from old.custom_mfa_enabled
       and new.allow_totp_mfa is not distinct from old.allow_totp_mfa
       and new.mfa_policy is not distinct from old.mfa_policy then
      return new;
    end if;
  end if;
  if new.custom_mfa_enabled is true
     and (new.allow_totp_mfa is distinct from true
          or new.mfa_policy is null or new.mfa_policy::text = 'disabled') then
    raise exception 'SMS_MFA_REQUIRES_TOTP' using errcode = '22023';
  end if;
  return new;
end $$;
revoke all on function private.spark_require_totp_alternative_v1() from public, anon, authenticated, service_role;
drop trigger if exists spark_require_totp_alternative_v1 on public.auth_security_settings;
create trigger spark_require_totp_alternative_v1
before insert or update of custom_mfa_enabled, allow_totp_mfa, mfa_policy
on public.auth_security_settings for each row
execute function private.spark_require_totp_alternative_v1();
notify pgrst, 'reload schema';
