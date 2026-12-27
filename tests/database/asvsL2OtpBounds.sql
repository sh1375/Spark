-- Isolated synthetic schema only. Never run this fixture against a real Spark DB.
begin;
create role anon;
create role authenticated;
create role service_role;
create schema private;
create table public.custom_mfa_challenges (created_at timestamptz not null default now(), expires_at timestamptz not null);
create table public.public_registration_challenges (like public.custom_mfa_challenges including all);
create table public.unified_recovery_challenges (like public.custom_mfa_challenges including all);
create table private.phone_otp_login_challenges_v2 (like public.custom_mfa_challenges including all);
create table public.phone_otp_challenges (like public.custom_mfa_challenges including all);
create table public.phone_password_reset_challenges (like public.custom_mfa_challenges including all);
create table public.auth_security_settings (recovery_otp_ttl_seconds integer, custom_mfa_challenge_ttl_seconds integer);
create table public.system_config (section text, key text, value text);
insert into public.auth_security_settings values (600,300);
insert into public.system_config values ('security','registration_phone_otp_ttl_seconds','300');
\ir ../../supabase/migrations/20261227143000_asvs_l2_otp_bounds.sql
insert into public.custom_mfa_challenges (expires_at) values (now()+interval '1 hour');
insert into private.phone_otp_login_challenges_v2 (expires_at) values (now()+interval '1 hour');
insert into public.public_registration_challenges (expires_at) values (now()+interval '2 minutes');
update public.custom_mfa_challenges set expires_at=now()+interval '1 day', created_at=now()+interval '1 day';
do $$
begin
  if (select expires_at-created_at from public.custom_mfa_challenges) <> interval '10 minutes' then raise exception 'MFA cap bypass'; end if;
  if (select expires_at-created_at from private.phone_otp_login_challenges_v2) <> interval '5 minutes' then raise exception 'phone login cap bypass'; end if;
  if (select expires_at-created_at from public.public_registration_challenges) <> interval '2 minutes' then raise exception 'short lifetime changed'; end if;
  begin
    update public.auth_security_settings set recovery_otp_ttl_seconds=601;
    raise exception 'invalid recovery policy accepted';
  exception when check_violation then null; end;
  begin
    update public.system_config set value='86400';
    raise exception 'invalid registration policy accepted';
  exception when check_violation then null; end;
  if has_function_privilege('authenticated','private.spark_cap_otp_lifetime_v1()','EXECUTE') then raise exception 'unexpected execute privilege'; end if;
end $$;
rollback;
