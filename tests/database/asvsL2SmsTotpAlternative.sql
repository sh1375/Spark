\set ON_ERROR_STOP on
begin;
-- Isolated synthetic schema only; never run against the real Spark database.
create role anon;
create role authenticated;
create role service_role;
create schema private;
create table public.auth_security_settings(custom_mfa_enabled boolean, allow_totp_mfa boolean, mfa_policy text, unrelated integer);
\ir ../../supabase/migrations/20261227223000_asvs_l2_sms_totp_alternative.sql
insert into public.auth_security_settings values(true,true,'optional',1);
update public.auth_security_settings set mfa_policy='required';
do $$
begin
  begin
    update public.auth_security_settings set allow_totp_mfa=false;
    raise exception 'SMS-only policy accepted';
  exception when invalid_parameter_value then
    if sqlerrm <> 'SMS_MFA_REQUIRES_TOTP' then raise; end if;
  end;
  begin
    update public.auth_security_settings set mfa_policy='disabled';
    raise exception 'Disabled TOTP enrollment with SMS accepted';
  exception when invalid_parameter_value then
    if sqlerrm <> 'SMS_MFA_REQUIRES_TOTP' then raise; end if;
  end;
end $$;
update public.auth_security_settings set custom_mfa_enabled=false,allow_totp_mfa=false,mfa_policy='disabled';
rollback;
