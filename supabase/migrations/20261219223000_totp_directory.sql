begin;
-- Keep mutation checks unchanged. Include security administrators in the read-only directory.
create or replace function public.security_admin_totp_v1(p_op text,p_data jsonb default '{}')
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
       p.is_security_admin is true as security_admin,
       exists(select from auth.mfa_factors f where f.user_id=p.user_id and f.factor_type='totp'
         and f.status='verified') as verified
     from public.profiles p left join private.totp_pauses a on a.target=p.user_id
     where p.is_active is true and p.account_status='ACTIVE'
      and (p.is_security_admin is true or (p.user_id<>actor_id and p.is_admin is not true))
      and (p_data->>'scope' is distinct from 'security' or p.is_security_admin is true)
      and strpos(lower(concat_ws(' ',p.full_name,p.username,p.user_id)),lower(left(coalesce(p_data->>'query',''),100)))>0
     order by a.expires nulls last,p.full_name,p.user_id limit 31
     offset greatest(0,coalesce((p_data->>'offset')::integer,0))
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
