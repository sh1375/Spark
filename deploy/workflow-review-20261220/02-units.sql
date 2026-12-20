begin;
-- Install the original reader relation only on databases missing the December workflow.
do $install$
begin
 if to_regclass('private.decision_reader_units') is null then
   if to_regprocedure('public._sync_minutes_decisions_before_units(uuid,jsonb,uuid[])') is not null then
     raise exception 'Incomplete reader migration. Check the existing sync wrapper before continuing.';
   end if;
   execute $setup$
create table private.decision_reader_units (
 decision_id uuid references public.minutes_decisions(id) on delete cascade,
 unit_id uuid references public.org_units(id) on delete cascade,
 primary key(decision_id,unit_id)
);
create index decision_reader_units_by_unit on private.decision_reader_units(unit_id,decision_id);
revoke all on private.decision_reader_units from public,anon,authenticated;

-- The existing draft RPC checks authorship and version. Keep assignments in the same transaction.
alter function public._sync_minutes_decisions(uuid,jsonb,uuid[]) rename to _sync_minutes_decisions_before_units;
revoke all on function public._sync_minutes_decisions_before_units(uuid,jsonb,uuid[]) from public,anon,authenticated;
create function public._sync_minutes_decisions(p_minute_id uuid,p_decisions jsonb,p_deleted_decision_ids uuid[] default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; item jsonb; decision uuid;
begin
 result:=public._sync_minutes_decisions_before_units(p_minute_id,p_decisions,p_deleted_decision_ids);
 for item in select value from jsonb_array_elements(p_decisions) where value ? 'related_unit_ids' loop
   decision:=(item->>'id')::uuid;
   if not exists(select from public.minutes_decisions where id=decision and minute_id=p_minute_id) then
     raise exception 'Invalid related decision';
   end if;
   delete from private.decision_reader_units where decision_id=decision;
   insert into private.decision_reader_units(decision_id,unit_id)
     select distinct decision,value::uuid from jsonb_array_elements_text(item->'related_unit_ids');
 end loop;
 return result;
end $$;
revoke all on function public._sync_minutes_decisions(uuid,jsonb,uuid[]) from public,anon,authenticated;

$setup$;
 end if;
end $install$;
create or replace function public.decision_unit_links_v1(p_minute_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_object_agg(id,units),'{}'::jsonb) from (
   select d.id,jsonb_agg(l.unit_id order by l.unit_id) units
   from private.decision_reader_units l join public.minutes_decisions d on l.decision_id=d.id
   join public.minutes m on m.id=d.minute_id
   where m.id=p_minute_id and private.is_current_session_fully_authorized()
     and (public.is_current_user_admin() or auth.uid() in (m.created_by_user_id,m.secretary_user_id,m.chair_user_id))
   group by d.id
 ) links
$$;

-- No access to parent minutes, attachments, assignment mutations or completion RPCs is granted.

-- Direct relationships only. Never infer membership from a label or an ancestor.
create or replace function private.direct_decision_units_v1(p_user uuid)
returns table(unit_id uuid, source text) language sql stable security definer set search_path='' as $$
 with viewer as (
   select user_id, primary_unit_id, primary_position_id from public.profiles
   where user_id=p_user and account_status='ACTIVE' and is_active is true
 ), assignments as (
   select p.unit_id, nullif(to_jsonb(a)->>'start_date','')::date starts,
          nullif(to_jsonb(a)->>'end_date','')::date ends
   from viewer v join public.org_position_members a on a.user_id=v.user_id
   join public.org_positions p on p.id=a.position_id
 ), primary_units as (
   select primary_unit_id id from viewer
   union select p.unit_id from viewer v join public.org_positions p on p.id=v.primary_position_id
 )
 select a.unit_id,'position' from assignments a
 where (a.starts is null or a.starts <= (now() at time zone 'Asia/Tehran')::date)
   and (a.ends is null or a.ends >= (now() at time zone 'Asia/Tehran')::date)
 union
 select u.id,'primary' from primary_units u where u.id is not null
   and not exists(select from assignments a where a.unit_id=u.id)
 union
 select u.id,'manager' from public.org_units u join viewer v
   on to_jsonb(u)->>'manager_user_id'=v.user_id::text
$$;
revoke all on function private.direct_decision_units_v1(uuid) from public,anon,authenticated;

create or replace function public.my_unit_decisions_v1() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'meeting',m.meeting_title_snapshot,'title',d.title,
   'related', (select string_agg(u.name,'، ' order by u.name) from private.decision_reader_units r join public.org_units u on u.id=r.unit_id where r.decision_id=d.id),
   'description',d.description,'status',d.status,'due_date',d.due_date,
   'unit',coalesce(nullif(d.responsible_unit_name_snapshot,''),ou.name)) order by m.submitted_at desc,d.id),'[]'::jsonb)
 from public.minutes_decisions d join public.minutes m on m.id=d.minute_id
 left join public.org_units ou on ou.id=d.responsible_unit_id
 where m.status='published' and private.is_current_session_fully_authorized()
 and exists (
   select from private.decision_reader_units l
   join private.direct_decision_units_v1(auth.uid()) member_unit on member_unit.unit_id=l.unit_id
   where l.decision_id=d.id
 )
$$;

create or replace function public.my_unit_decisions_v2()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare scope_units jsonb;
begin
 if auth.uid() is null or private.is_current_session_fully_authorized() is not true then
   return jsonb_build_object('state','session');
 end if;
 if not exists(select from public.profiles where user_id=auth.uid() and is_active is true and account_status='ACTIVE') then
   return jsonb_build_object('state','profile');
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',u.name,'manager',s.manager) order by u.name,u.id),'[]'::jsonb)
 into scope_units from public.org_units u join (
   select unit_id,bool_or(source='manager') manager
   from private.direct_decision_units_v1(auth.uid()) group by unit_id
 ) s on s.unit_id=u.id;
 return jsonb_build_object('state','ok','units',scope_units,'items',public.my_unit_decisions_v1());
end $$;
revoke all on function public.my_unit_decisions_v1(),public.my_unit_decisions_v2() from public,anon;
grant execute on function public.my_unit_decisions_v1(),public.my_unit_decisions_v2() to authenticated;
revoke all on function public.my_unit_decisions_v1(),public.decision_unit_links_v1(uuid) from public,anon;
grant execute on function public.my_unit_decisions_v1(),public.decision_unit_links_v1(uuid) to authenticated;
-- Return labels only for decision IDs visible through the existing view RPC.
create or replace function public.visible_decision_units_v1(p_minute_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 with visible as (
   select item->>'id' id from public.get_minutes_decisions_for_view(p_minute_id) v
   cross join lateral jsonb_array_elements(case when jsonb_typeof(to_jsonb(v))='array'
     then to_jsonb(v) else jsonb_build_array(to_jsonb(v)) end) item
   where private.is_current_session_fully_authorized()
 ), labels as (
   select d.id,string_agg(u.name,'، ' order by u.name,u.id) names
   from private.decision_reader_units r join public.org_units u on u.id=r.unit_id
   join public.minutes_decisions d on d.id=r.decision_id
   where d.minute_id=p_minute_id and d.id::text in (select id from visible)
   group by d.id
 )
 select coalesce(jsonb_object_agg(id,names),'{}'::jsonb) from labels
$$;
revoke all on function public.visible_decision_units_v1(uuid) from public,anon;
grant execute on function public.visible_decision_units_v1(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
