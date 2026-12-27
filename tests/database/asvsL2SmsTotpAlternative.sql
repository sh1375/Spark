\set ON_ERROR_STOP on
begin;
create temporary table spark_l2_mfa_fixture(custom_mfa_enabled boolean, allow_totp_mfa boolean, mfa_policy text, unrelated integer);
-- Run against an isolated Test schema which includes the auth_security_settings table.
\ir ../../supabase/migrations/20261227223000_asvs_l2_sms_totp_alternative.sql
create trigger spark_l2_mfa_fixture_guard before insert or update of custom_mfa_enabled, allow_totp_mfa, mfa_policy
on spark_l2_mfa_fixture for each row execute function private.spark_require_totp_alternative_v1();
insert into spark_l2_mfa_fixture values(true,true,'optional',1);
update spark_l2_mfa_fixture set mfa_policy='required';
do $$
begin
  begin
    update spark_l2_mfa_fixture set allow_totp_mfa=false;
    raise exception 'SMS-only policy accepted';
  exception when invalid_parameter_value then
    if sqlerrm <> 'SMS_MFA_REQUIRES_TOTP' then raise; end if;
  end;
  begin
    update spark_l2_mfa_fixture set mfa_policy='disabled';
    raise exception 'Disabled TOTP enrollment with SMS accepted';
  exception when invalid_parameter_value then
    if sqlerrm <> 'SMS_MFA_REQUIRES_TOTP' then raise; end if;
  end;
end $$;
update spark_l2_mfa_fixture set custom_mfa_enabled=false,allow_totp_mfa=false,mfa_policy='disabled';
rollback;
