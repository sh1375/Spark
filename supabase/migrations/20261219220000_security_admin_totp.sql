begin;
-- A request is bound to the manager, current session, target, action and target version.
create table private.totp_admin_requests(
 session_id uuid primary key, actor uuid not null, target uuid not null, action text not null,
 ticket uuid not null, requested_at timestamptz not null, target_version timestamptz,
 reason text not null
);
create table private.totp_pauses(
 target uuid primary key references public.profiles(user_id) on delete cascade,
 expires timestamptz not null
);
revoke all on private.totp_admin_requests,private.totp_pauses from public,anon,authenticated;

create function private.apply_admin_totp_change(
 target_id uuid, operation text, actor_id uuid, sid uuid, reason_text text
) returns void language plpgsql security definer set search_path='' as $$
declare message_text text;
begin
 if operation not in ('pause','enable','reset','resume') or operation is null then raise exception 'INVALID_ACTION'; end if;
 update public.session_security_state set revoked_at=clock_timestamp()
 where user_id=target_id and revoked_at is null;
 delete from auth.sessions where user_id=target_id;
 if operation='reset' then
   delete from auth.mfa_factors where user_id=target_id and factor_type='totp';
 end if;
 perform set_config('app.mfa_method_write','true',true);
 -- TOTP without a verified factor routes to enroll_mfa, never password-only access.
 update public.profiles set mfa_method=case when operation='pause' then null else 'totp' end,
   updated_at=clock_timestamp() where user_id=target_id;
 perform set_config('app.mfa_method_write','false',true);
 delete from private.totp_pauses where target=target_id;
 if operation='pause' then
   insert into private.totp_pauses values(target_id,clock_timestamp()+interval '15 minutes');
 end if;
 message_text:=case operation
   when 'pause' then 'الزام ورود با Authenticator به مدت ۱۵ دقیقه تعلیق شد.'
   when 'reset' then 'Authenticator قبلی باطل شد. برای ورود دوباره آن را راه‌اندازی کنید.'
   else 'الزام ورود با Authenticator فعال شد.' end;
 insert into public.security_audit_events(user_id,actor_user_id,target_user_id,event_type,event_category,
   severity,session_id,result,metadata)
 values(target_id,actor_id,target_id,'admin_totp_'||operation,'mfa','warning',sid,'success',
   jsonb_build_object('reason',reason_text));
 insert into public.notifications(user_id,title,message,type,read)
 values(target_id,'تغییر امنیت حساب',message_text||' اگر انتظار این تغییر را نداشتید با مسئول امنیت تماس بگیرید.','system',false);
end $$;
revoke all on function private.apply_admin_totp_change(uuid,text,uuid,uuid,text) from public,anon,authenticated;

create function private.resume_expired_totp() returns void language plpgsql security definer set search_path='' as $$
declare t record;
begin
 delete from private.totp_admin_requests where requested_at<now()-interval '5 minutes';
 for t in select p.user_id,p.mfa_method from public.profiles p join private.totp_pauses a on a.target=p.user_id
   where a.expires<=now() for update of p skip locked loop
   if not exists(select from private.totp_pauses where target=t.user_id and expires<=now()) then continue; end if;
   if t.mfa_method is null then
     perform private.apply_admin_totp_change(t.user_id,'resume',null,null,'Automatic expiry');
   else
     delete from private.totp_pauses where target=t.user_id;
   end if;
 end loop;
end $$;
revoke all on function private.resume_expired_totp() from public,anon,authenticated;
select cron.schedule('spark-resume-totp','* * * * *','select private.resume_expired_totp()');

create function public.security_admin_totp_v1(p_op text,p_data jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 actor_id uuid:=auth.uid(); sid uuid:=(auth.jwt()->>'session_id')::uuid;
 req private.totp_admin_requests; t public.profiles; policy public.auth_security_settings;
 proof timestamptz; subject uuid; action_name text; reason_text text;
begin
 if actor_id is null or sid is null or private.is_current_session_fully_authorized() is not true
    or not exists(select from public.profiles where user_id=actor_id and is_security_admin is true
      and is_active is true and account_status='ACTIVE' for share)
 then return '{"error":"DENIED"}'; end if;
 if p_op='search' then
   return jsonb_build_object('users',(select coalesce(jsonb_agg(x),'[]') from (
     select p.user_id,p.full_name,p.username,p.mfa_method,a.expires,
       exists(select from auth.mfa_factors f where f.user_id=p.user_id and f.factor_type='totp'
         and f.status='verified') as verified
     from public.profiles p left join private.totp_pauses a on a.target=p.user_id
     where p.user_id<>actor_id and p.is_active is true and p.account_status='ACTIVE'
      and p.is_security_admin is not true and p.is_admin is not true
      and strpos(lower(concat_ws(' ',p.full_name,p.username,p.user_id)),lower(left(coalesce(p_data->>'query',''),100)))>0
     order by a.expires nulls last,p.full_name,p.user_id limit 30
   ) x));
 end if;
 if p_op='prepare' then
   subject:=(p_data->>'target')::uuid; action_name:=p_data->>'action'; reason_text:=btrim(p_data->>'reason');
   if action_name is null or action_name not in ('pause','enable','reset')
      or coalesce(length(reason_text),0) not between 8 and 300 then return '{"error":"INVALID"}'; end if;
 elsif p_op='confirm' then
   delete from private.totp_admin_requests where session_id=sid and actor=actor_id
     and ticket=(p_data->>'ticket')::uuid returning * into req;
   if not found or req.requested_at<clock_timestamp()-interval '2 minutes' then return '{"error":"EXPIRED"}'; end if;
   select max(greatest(c.created_at,c.updated_at)) into proof from auth.mfa_amr_claims c
     join auth.sessions s on s.id=c.session_id where c.session_id=sid and s.user_id=actor_id
     and s.aal::text='aal2' and c.authentication_method='totp' and (s.not_after is null or s.not_after>now());
   if auth.jwt()->>'aal' is distinct from 'aal2' or proof is null or proof<=req.requested_at or proof>clock_timestamp()
     then return '{"error":"PROOF"}'; end if;
   subject:=req.target; action_name:=req.action; reason_text:=req.reason;
 else return '{"error":"INVALID"}'; end if;
 select * into t from public.profiles where user_id=subject and user_id<>actor_id and is_active is true
   and account_status='ACTIVE' and is_admin is not true and is_security_admin is not true for update;
 if not found or t.mfa_method is not null and t.mfa_method<>'totp' then return '{"error":"PROTECTED"}'; end if;
 if p_op='confirm' and t.updated_at is distinct from req.target_version then return '{"error":"STALE"}'; end if;
 select * into policy from public.auth_security_settings where id=1 for share;
 if not found or policy.allow_totp_mfa is not true or coalesce(policy.mfa_policy,'disabled')='disabled'
   then return '{"error":"POLICY"}'; end if;
 if action_name='pause' and (policy.mfa_policy is distinct from 'optional' or t.mfa_enrollment_required is true
   or t.mfa_method is distinct from 'totp' or not exists(select from cron.job where jobname='spark-resume-totp' and active)
   or not exists(select from auth.mfa_factors where user_id=subject and factor_type='totp' and status='verified'))
   then return '{"error":"REQUIRED"}'; end if;
 if action_name='enable' and t.mfa_method='totp' then return '{"error":"STALE"}'; end if;
 if p_op='prepare' then
   delete from private.totp_admin_requests where session_id=sid;
   insert into private.totp_admin_requests values(sid,actor_id,subject,action_name,gen_random_uuid(),
     clock_timestamp(),t.updated_at,reason_text) returning * into req;
   return jsonb_build_object('ticket',req.ticket);
 end if;
 perform private.apply_admin_totp_change(subject,action_name,actor_id,sid,reason_text);
 return '{"ok":true}';
end $$;
revoke all on function public.security_admin_totp_v1(text,jsonb) from public,anon;
grant execute on function public.security_admin_totp_v1(text,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
