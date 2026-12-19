begin;

-- A private, short-lived receipt of an already completed account recovery.
-- No OTP, password, TOTP key or QR code is stored here.
create table private.console_security_admin_recovery_receipts (
  target uuid primary key references public.profiles(user_id) on delete cascade,
  challenge_id uuid not null unique,
  account_version text not null,
  recorded_at timestamptz not null default clock_timestamp()
);
revoke all on private.console_security_admin_recovery_receipts
  from public, anon, authenticated, service_role;

-- Only the existing service-only password recovery flow can finalize a
-- verified claim. Record the receipt in the same transaction as finalization.
create function public.finalize_recovery_with_console_receipt(p_challenge_id uuid, p_claim_id uuid, p_target uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  result jsonb;
begin
  result := to_jsonb(public.finalize_unified_recovery_completion_v2(p_challenge_id,p_claim_id,true));
  if result->'ok' = 'true'::jsonb then
    insert into private.console_security_admin_recovery_receipts (target, challenge_id, account_version)
    select p.user_id, p_challenge_id, u.xmin::text
    from public.profiles p join auth.users u on u.id=p.user_id
      join public.unified_recovery_challenges c on c.id=p_challenge_id and c.user_id=p.user_id
    where p.user_id=p_target and p.is_security_admin is true and p.is_active is true
      and p.account_status='ACTIVE' and p.mfa_method='totp'
    on conflict (target) do update set challenge_id=excluded.challenge_id,
      account_version=excluded.account_version, recorded_at=excluded.recorded_at
      where private.console_security_admin_recovery_receipts.challenge_id<>excluded.challenge_id;
  end if;
  return result;
end
$$;
revoke all on function public.finalize_recovery_with_console_receipt(uuid,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.finalize_recovery_with_console_receipt(uuid,uuid,uuid) to service_role;

-- Clear expired receipts independently of user or operator activity.
select cron.schedule('spark-expire-console-recovery', '* * * * *',
  'delete from private.console_security_admin_recovery_receipts where recorded_at <= clock_timestamp()-interval ''10 minutes''');

create function private.reset_sole_security_admin_from_console(
  p_target uuid, p_username text, p_reason text
) returns text language plpgsql security invoker set search_path='' as $$
declare
  current_version text;
  challenge uuid;
begin
  if session_user <> 'postgres'
     or p_target is null or p_username is null
     or coalesce(length(btrim(p_reason)),0) not between 8 and 240 then
    raise exception 'INVALID_CONSOLE_RECOVERY';
  end if;
  -- Serialize against role and profile changes. Never promote any account.
  lock table public.profiles in share row exclusive mode;
  if (select count(*) from public.profiles where is_security_admin is true
      and is_active is true and account_status='ACTIVE') <> 1 then
    raise exception 'SOLE_ACTIVE_SECURITY_ADMIN_REQUIRED';
  end if;
  select u.xmin::text into current_version
  from public.profiles p join auth.users u on u.id=p.user_id
  where p.user_id=p_target and p.username=p_username and p.is_security_admin is true
    and p.is_active is true and p.account_status='ACTIVE' and p.mfa_method='totp'
  for update of u;
  if not found or not exists (select from auth.mfa_factors f
     where f.user_id=p_target and f.factor_type='totp' and f.status='verified') then
    raise exception 'TARGET_NOT_ELIGIBLE';
  end if;

  delete from private.console_security_admin_recovery_receipts
    where target=p_target and account_version=current_version
      and recorded_at > clock_timestamp()-interval '10 minutes'
    returning challenge_id into challenge;
  if not found then raise exception 'FRESH_VERIFIED_PASSWORD_RECOVERY_REQUIRED'; end if;

  -- Existing reset primitive revokes sessions, removes old TOTP, leaves
  -- canonical TOTP required for enrollment, and writes audit + notification.
  perform private.apply_admin_totp_change(
    p_target, 'reset', null, null,
    'Local owner console; verified account recovery '||challenge||'; '||btrim(p_reason));
  return 'CONSOLE_TOTP_RESET_COMMITTED';
end
$$;
revoke all on function private.reset_sole_security_admin_from_console(uuid,text,text)
  from public, anon, authenticated, service_role;

commit;
