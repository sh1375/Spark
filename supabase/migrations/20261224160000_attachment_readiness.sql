create or replace function public.spark_attachment_config(a uuid, changes jsonb, reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.spark_attachment_policy; old_value jsonb;
begin
 if not exists(select from public.profiles where user_id=a and is_security_admin and is_active and account_status='ACTIVE') then raise insufficient_privilege; end if;
 select * into strict p from public.spark_attachment_policy for update;
 old_value:=to_jsonb(p)||jsonb_build_object('senders',coalesce((select jsonb_agg(user_id order by user_id) from public.spark_encrypted_senders),'[]'));
 if changes is null then return old_value; end if;
 if (changes->>'revision')::bigint is distinct from p.revision then raise exception using errcode='PT409', message='STALE'; end if;
 if changes ? 'target' then
   if not exists(select from public.profiles where user_id=(changes->>'target')::uuid) then raise insufficient_privilege; end if;
   if changes->'allow'='true'::jsonb then
     insert into public.spark_encrypted_senders values((changes->>'target')::uuid) on conflict do nothing;
   else delete from public.spark_encrypted_senders where user_id=(changes->>'target')::uuid; end if;
 end if;
 p:=jsonb_populate_record(p,changes-'singleton'-'revision');
 update public.spark_attachment_policy set revision=revision+1, enabled=p.enabled, stopped=p.stopped,
 direct=p.direct,groups=p.groups,channels=p.channels,images=p.images,documents=p.documents,archives=p.archives,
 max_mib=p.max_mib,user_mib=p.user_mib,ip_mib=p.ip_mib,user_rate=p.user_rate,ip_rate=p.ip_rate returning * into p;
 insert into public.spark_attachment_audit(actor,reason,previous,updated) values(a,reason,old_value,to_jsonb(p)||jsonb_build_object('senders',coalesce((select jsonb_agg(user_id order by user_id) from public.spark_encrypted_senders),'[]')));
 return to_jsonb(p)||jsonb_build_object('senders',coalesce((select jsonb_agg(user_id order by user_id) from public.spark_encrypted_senders),'[]'));
end $$;

create or replace function public.spark_attachment_check(a uuid,d uuid,s text,k text,n bigint,writing boolean)
returns bigint language plpgsql security definer set search_path='' as $$
declare p public.spark_attachment_policy;
begin
 select * into strict p from public.spark_attachment_policy for share;
 if not exists(select from public.profiles where user_id=a and is_active and account_status='ACTIVE')
 or (case s when 'direct' then exists(select from public.chat_conversations c where c.id=d and a in(c.participant_a,c.participant_b))
 else s in ('group','channel') and exists(
 select from public.channels c join public.channel_members m on m.channel_id=c.id
 where c.id=d and c.type::text=s and m.user_id=a and
 (not writing or (s='group' and not coalesce(c.is_locked,false)) or (s='channel' and (m.role='admin' or c.created_by=a))))
 end) is not true then raise insufficient_privilege using message='ACCESS'; end if;
 if not p.enabled then raise insufficient_privilege using message='DISABLED'; end if;
 if p.stopped then raise insufficient_privilege using message='STOPPED'; end if;
 if (case s when 'direct' then p.direct when 'group' then p.groups when 'channel' then p.channels end)
 is not true then raise insufficient_privilege using message='DESTINATION'; end if;
 if (case k when 'image' then p.images when 'document' then p.documents when 'archive' then p.archives end)
 is not true then raise insufficient_privilege using message='KIND'; end if;
 if (n between 1 and p.max_mib*1048576) is not true then raise exception using errcode='PT413',message='SIZE'; end if;
 return p.revision;
end $$;

create or replace function public.spark_attachment_claim(a uuid,d uuid,room boolean,k text,n bigint,addr inet,request_id uuid,locked boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.spark_attachment_policy; s text:='direct'; r bigint;
begin
 if room then select type into strict s from public.channels where id=d; end if;
 r:=public.spark_attachment_check(a,d,s,k,n,true);
 if locked and (k<>'archive' or not exists(select from public.spark_encrypted_senders where user_id=a)) then raise insufficient_privilege using message='ENCRYPTED'; end if;
 perform pg_advisory_xact_lock(28413502);
 select * into strict p from public.spark_attachment_policy;
 delete from public.spark_attachment_jobs where started<clock_timestamp()-interval '25 hours';
 update public.spark_attachment_jobs set status='expired' where status='pending' and started<clock_timestamp()-interval '120 seconds';
 if exists(select from public.spark_attachment_jobs where id=request_id) then return jsonb_build_object('error','DUPLICATE'); end if;
 if (select count(*) from public.spark_attachment_jobs where status='pending')>=2
 or exists(select from public.spark_attachment_jobs where status='pending' and actor=a)
 then return jsonb_build_object('error','BUSY'); end if;
 if (select count(*) filter(where actor=a and started>now()-interval '1 minute')>=p.user_rate
   or count(*) filter(where ip=addr and started>now()-interval '1 minute')>=p.ip_rate
   or coalesce(sum(bytes) filter(where actor=a),0)+n>p.user_mib*1048576::bigint
   or coalesce(sum(bytes) filter(where ip=addr),0)+n>p.ip_mib*1048576::bigint
   from public.spark_attachment_jobs where started>now()-interval '24 hours')
 then return jsonb_build_object('error','QUOTA'); end if;
 insert into public.spark_attachment_jobs(id,actor,ip,destination,scope,kind,bytes,revision,encrypted) values(request_id,a,addr,d,s,k,n,r,locked);
 return jsonb_build_object('revision',r,'scope',s);
end $$;


-- Derive the projection from the same locked check as admission and message linking.
create or replace function public.spark_attachment_effective(a uuid,d uuid,room boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.spark_attachment_policy; s text:='direct'; k text; allowed text[]:='{}';
begin
 if room then select type into strict s from public.channels where id=d; end if;
 select * into strict p from public.spark_attachment_policy for share;
 foreach k in array array['image','document','archive'] loop
   begin
     perform public.spark_attachment_check(a,d,s,k,1,true);
     allowed:=array_append(allowed,k);
   exception when insufficient_privilege then
     if sqlerrm <> 'KIND' then raise; end if;
   end;
 end loop;
 if cardinality(allowed)=0 then raise insufficient_privilege using message='KIND'; end if;
 return jsonb_build_object('kinds',allowed,'maxBytes',p.max_mib*1048576,
   'encrypted','archive'=any(allowed) and exists(select from public.spark_encrypted_senders where user_id=a));
end $$;
revoke all on function public.spark_attachment_effective(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.spark_attachment_effective(uuid,uuid,boolean) to service_role;
-- PostgreSQL delivers NOTIFY only after a successful transaction commit.
notify pgrst, 'reload schema';
