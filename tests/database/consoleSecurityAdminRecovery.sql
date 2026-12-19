-- Run from this directory using psql against a disposable PostgreSQL database.
-- The setup creates mock platform objects; the migrations and reset logic are real.
\set ON_ERROR_STOP on
\ir fixtures/consoleSecurityAdminRecovery.setup.sql
\ir ../../supabase/migrations/20261219220000_security_admin_totp.sql
\ir ../../supabase/migrations/20261219230000_console_security_admin_recovery.sql

do $$
declare
  admin_id constant uuid := '10000000-0000-0000-0000-000000000001';
  other_id constant uuid := '10000000-0000-0000-0000-000000000002';
  proof_id constant uuid := '20000000-0000-0000-0000-000000000001';
  claim_id constant uuid := '30000000-0000-0000-0000-000000000001';
  session_id constant uuid := '40000000-0000-0000-0000-000000000001';
begin
  if has_function_privilege('authenticated','public.finalize_recovery_with_console_receipt(uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('anon','public.finalize_recovery_with_console_receipt(uuid,uuid,uuid)','EXECUTE')
    or not has_function_privilege('service_role','public.finalize_recovery_with_console_receipt(uuid,uuid,uuid)','EXECUTE')
    or has_function_privilege('service_role','private.reset_sole_security_admin_from_console(uuid,text,text)','EXECUTE')
    or has_table_privilege('service_role','private.console_security_admin_recovery_receipts','INSERT')
  then raise exception 'unexpected access grants'; end if;

  insert into public.profiles values
    (admin_id,'synthetic-admin','totp',true,true,true,'ACTIVE',now()),
    (other_id,'synthetic-peer','totp',false,false,true,'ACTIVE',now());
  insert into auth.users(id) values (admin_id),(other_id);
  insert into auth.mfa_factors values (admin_id,'totp','verified'),(other_id,'totp','verified');
  insert into auth.sessions values (session_id,admin_id,'aal2',null);
  insert into public.session_security_state values (admin_id,null);
  insert into public.unified_recovery_challenges values (proof_id,admin_id,claim_id,false);
end
$$;

do $$
declare
  uid constant uuid := '10000000-0000-0000-0000-000000000001';
  other_uid constant uuid := '10000000-0000-0000-0000-000000000002';
  proof_id constant uuid := '20000000-0000-0000-0000-000000000001';
  claim_id constant uuid := '30000000-0000-0000-0000-000000000001';
  saved_at timestamptz;
  res jsonb;
begin
  begin
    perform private.reset_sole_security_admin_from_console(uid,'synthetic-admin','Verified synthetic recovery');
    raise exception 'unverified reset succeeded';
  exception when others then
    if sqlerrm<>'FRESH_VERIFIED_PASSWORD_RECOVERY_REQUIRED' then raise; end if;
  end;
  res:=public.finalize_recovery_with_console_receipt(proof_id,other_uid,uid);
  if res->'ok' is distinct from 'false'::jsonb or exists(select from private.console_security_admin_recovery_receipts) then
    raise exception 'failed proof produced receipt';
  end if;
  res:=public.finalize_recovery_with_console_receipt(proof_id,claim_id,uid);
  if res->'ok' is distinct from 'true'::jsonb then raise exception 'verified finalization failed'; end if;

  update public.profiles set is_security_admin=true where user_id=other_uid;
  begin
    perform private.reset_sole_security_admin_from_console(uid,'synthetic-admin','Verified synthetic recovery');
    raise exception 'multiple admins accepted';
  exception when others then
    if sqlerrm<>'SOLE_ACTIVE_SECURITY_ADMIN_REQUIRED' then raise; end if;
  end;
  update public.profiles set is_security_admin=false where user_id=other_uid;

  select recorded_at into strict saved_at from private.console_security_admin_recovery_receipts where target=uid;
  update private.console_security_admin_recovery_receipts set recorded_at=now()-interval '11 minutes' where target=uid;
  begin
    perform private.reset_sole_security_admin_from_console(uid,'synthetic-admin','Verified synthetic recovery');
    raise exception 'expired proof accepted';
  exception when others then
    if sqlerrm<>'FRESH_VERIFIED_PASSWORD_RECOVERY_REQUIRED' then raise; end if;
  end;
  update private.console_security_admin_recovery_receipts set recorded_at=saved_at where target=uid;
  begin
    perform private.reset_sole_security_admin_from_console(uid,'wrong-target','Verified synthetic recovery');
    raise exception 'mismatched target accepted';
  exception when others then
    if sqlerrm<>'TARGET_NOT_ELIGIBLE' then raise; end if;
  end;

  begin
    update auth.users set marker=marker+1 where id=uid;
    perform private.reset_sole_security_admin_from_console(uid,'synthetic-admin','Verified synthetic recovery');
    raise exception 'stale account version accepted';
  exception when others then
    if sqlerrm<>'FRESH_VERIFIED_PASSWORD_RECOVERY_REQUIRED' then raise; end if;
  end;

  if private.reset_sole_security_admin_from_console(uid,'synthetic-admin','Verified synthetic recovery')
       <> 'CONSOLE_TOTP_RESET_COMMITTED' then
    raise exception 'expected successful reset';
  end if;
  if exists(select from auth.mfa_factors where user_id=uid)
     or not exists(select from auth.mfa_factors where user_id=other_uid)
     or exists(select from auth.sessions where user_id=uid)
     or exists(select from public.session_security_state where user_id=uid and revoked_at is null)
     or not exists(select from public.profiles where user_id=uid and mfa_method='totp' and is_security_admin)
     or exists(select from private.console_security_admin_recovery_receipts)
     or not exists(select from public.security_audit_events where target_user_id=uid and event_type='admin_totp_reset')
  then raise exception 'reset postconditions failed'; end if;
  res:=public.finalize_recovery_with_console_receipt(proof_id,claim_id,uid);
  if res->'ok' is distinct from 'false'::jsonb or exists(select from private.console_security_admin_recovery_receipts) then
    raise exception 'consumed proof could be reused';
  end if;
end
$$;
