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

create or replace function public.my_unit_decisions_v1() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'title',d.title,
   'related', (select string_agg(u.name,'، ' order by u.name) from private.decision_reader_units r join public.org_units u on u.id=r.unit_id where r.decision_id=d.id),
   'description',d.description,'status',d.status,'due_date',d.due_date,
   'unit',coalesce(nullif(d.responsible_unit_name_snapshot,''),ou.name)) order by m.submitted_at desc,d.id),'[]'::jsonb)
 from public.minutes_decisions d join public.minutes m on m.id=d.minute_id
 left join public.org_units ou on ou.id=d.responsible_unit_id
 where m.status='published' and private.is_current_session_fully_authorized()
 and exists (
   select from private.decision_reader_units l
   join public.profiles viewer on viewer.user_id=auth.uid() and viewer.is_active and viewer.account_status='ACTIVE'
   where l.decision_id=d.id and (
     exists (
       select from public.org_positions p join public.org_position_members u on u.position_id=p.id
       where p.unit_id=l.unit_id and u.user_id=viewer.user_id
     and ((to_jsonb(u)->>'start_date')::date is null or (to_jsonb(u)->>'start_date')::date <= (now() at time zone 'Asia/Tehran')::date)
     and ((to_jsonb(u)->>'end_date')::date is null or (to_jsonb(u)->>'end_date')::date >= (now() at time zone 'Asia/Tehran')::date)
     )
     or (
       -- Respect explicit expired/future assignments even if the primary profile is stale.
       not exists (
         select from public.org_position_members a join public.org_positions ap on ap.id=a.position_id
         where a.user_id=viewer.user_id and ap.unit_id=l.unit_id
       )
       and (
         (viewer.primary_unit_id=l.unit_id)
         or exists(select from public.org_positions primary_pos
                   where primary_pos.id=viewer.primary_position_id and primary_pos.unit_id=l.unit_id)
       )
     )
   )
 )
$$;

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
