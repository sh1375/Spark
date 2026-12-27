-- Level 2 candidate: enforce the actual database issuance lifetime, not only
-- UI configuration. Historical/consumed rows are not rewritten.
-- Deploy *with* the coordinated OTP hash version and let in-flight old codes
-- drain (or request a new code); never support a weaker fallback digest.
create or replace function private.spark_cap_otp_lifetime_v1()
returns trigger language plpgsql
set search_path = pg_catalog
as $$
declare cap_seconds integer := TG_ARGV[0]::integer;
begin
  if new.created_at is null or new.expires_at is null or cap_seconds not between 1 and 600 then
    raise exception 'INVALID_OTP_EXPIRY' using errcode = '22023';
  end if;
  -- created_at is the original issue time, not the resend time.
  if TG_OP = 'UPDATE' then
    new.created_at := old.created_at;
  end if;
  new.expires_at := least(new.expires_at, new.created_at + make_interval(secs => cap_seconds));
  return new;
end $$;
revoke all on function private.spark_cap_otp_lifetime_v1() from public, anon, authenticated, service_role;
-- Exact tables/columns observed in Mobinet's schema catalog.
drop trigger if exists spark_cap_otp_lifetime_v1 on public.custom_mfa_challenges;
create trigger spark_cap_otp_lifetime_v1 before insert or update of expires_at, created_at
on public.custom_mfa_challenges for each row execute function private.spark_cap_otp_lifetime_v1('600');
drop trigger if exists spark_cap_otp_lifetime_v1 on public.public_registration_challenges;
create trigger spark_cap_otp_lifetime_v1 before insert or update of expires_at, created_at
on public.public_registration_challenges for each row execute function private.spark_cap_otp_lifetime_v1('600');
drop trigger if exists spark_cap_otp_lifetime_v1 on public.unified_recovery_challenges;
create trigger spark_cap_otp_lifetime_v1 before insert or update of expires_at, created_at
on public.unified_recovery_challenges for each row execute function private.spark_cap_otp_lifetime_v1('600');
drop trigger if exists spark_cap_otp_lifetime_v1 on private.phone_otp_login_challenges_v2;
create trigger spark_cap_otp_lifetime_v1 before insert or update of expires_at, created_at
on private.phone_otp_login_challenges_v2 for each row execute function private.spark_cap_otp_lifetime_v1('300');
-- Historical installations may still contain this retired OTP table. Mobinet
-- and the current application use private.phone_otp_login_challenges_v2.
-- The active tables above remain mandatory; cap the legacy table if present.
DO $legacy$
BEGIN
  IF to_regclass('public.phone_otp_challenges') IS NOT NULL THEN
    EXECUTE 'DROP TRIGGER IF EXISTS spark_cap_otp_lifetime_v1 ON public.phone_otp_challenges';
    EXECUTE 'CREATE TRIGGER spark_cap_otp_lifetime_v1 BEFORE INSERT OR UPDATE OF expires_at, created_at ON public.phone_otp_challenges FOR EACH ROW EXECUTE FUNCTION private.spark_cap_otp_lifetime_v1(''600'')';
  END IF;
END
$legacy$;
drop trigger if exists spark_cap_otp_lifetime_v1 on public.phone_password_reset_challenges;
create trigger spark_cap_otp_lifetime_v1 before insert or update of expires_at, created_at
on public.phone_password_reset_challenges for each row execute function private.spark_cap_otp_lifetime_v1('600');

-- Do not silently rewrite operator security settings. A legacy out-of-range
-- installation must first lower the relevant value through its approved admin
-- configuration path. Mobinet currently reports 600/300 and registration 300.
alter table public.auth_security_settings
  drop constraint if exists spark_l2_oob_ttl_v1;
alter table public.auth_security_settings
  add constraint spark_l2_oob_ttl_v1 check (
    recovery_otp_ttl_seconds is not null and recovery_otp_ttl_seconds between 60 and 600
    and custom_mfa_challenge_ttl_seconds is not null and custom_mfa_challenge_ttl_seconds between 30 and 600
  );
alter table public.system_config
  drop constraint if exists spark_l2_registration_otp_ttl_v1;
alter table public.system_config
  add constraint spark_l2_registration_otp_ttl_v1 check (
    case when section='security' and key='registration_phone_otp_ttl_seconds' then
      case when value ~ '^[0-9]{1,3}$' then value::integer between 60 and 600 else false end
    else true end
  );
notify pgrst, 'reload schema';
