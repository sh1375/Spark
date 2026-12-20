-- Apply after 08. Selection follows unit and reporting hierarchies.
-- Unit-wide reading remains direct. Descendant staff require individual assignment.
begin;
create or replace function private.decision_candidates_v1(p_user uuid)
returns table(unit_id uuid, priority integer)
language sql stable security definer set search_path='' as $$
 with recursive viewer as (
   select user_id,primary_position_id from public.profiles
   where user_id=p_user and account_status='ACTIVE' and is_active is true
 ), positions as (
   select p.id,p.unit_id,p.parent_position_id from public.org_positions p
   cross join viewer v where exists(
     select from public.org_position_members m where m.user_id=v.user_id and m.position_id=p.id
       and coalesce(nullif(to_jsonb(m)->>'start_date','')::date,'-infinity'::date)<=(now() at time zone 'Asia/Tehran')::date
       and coalesce(nullif(to_jsonb(m)->>'end_date','')::date,'infinity'::date)>=(now() at time zone 'Asia/Tehran')::date
   ) or (p.id=v.primary_position_id and not exists(
     select from public.org_position_members m where m.user_id=v.user_id and m.position_id=p.id))
 ), reporting as (
   select id,unit_id,parent_position_id from positions
   union
   select p.id,p.unit_id,p.parent_position_id from public.org_positions p
   join reporting child on child.parent_position_id=p.id
 ), seeds as (
   select d.unit_id id,case when d.source='manager' then 0 else 1 end rank_no
     from private.direct_decision_units_v1(p_user) d
   union select u.id,0 from public.org_units u join positions p
     on p.id::text=to_jsonb(u)->>'manager_position_id'
   union select unit_id,2 from reporting where unit_id is not null
 ), tree as (
   select id,rank_no from seeds
   union
   select parent.id,2 from tree child join public.org_units u on u.id=child.id
   join public.org_units parent on parent.id::text=coalesce(nullif(to_jsonb(u)->>'parent_unit_id',''),to_jsonb(u)->>'parent_id')
 )
 select id,min(rank_no) from tree where id is not null group by id
$$;
revoke all on function private.decision_candidates_v1(uuid) from public,anon,authenticated;

create or replace function public.decision_directory_v1() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_object_agg(unit_id,ids),'{}'::jsonb) from (
   select u.unit_id,jsonb_agg(p.user_id order by u.priority,p.full_name,p.user_id) ids
   from public.profiles_public p cross join lateral private.decision_candidates_v1(p.user_id) u
   where private.is_current_session_fully_authorized() and u.unit_id is not null group by u.unit_id
 ) directory
$$;

create or replace function public._sync_minutes_decisions(p_minute_id uuid,p_decisions jsonb,p_deleted_decision_ids uuid[] default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; item jsonb; decision uuid; responsible uuid; lead_id uuid; candidate record; staff jsonb; readers jsonb; original jsonb;
begin
 -- Preserve the existing primary assignment when editing unrelated draft fields.
 select coalesce(jsonb_object_agg(d.id,jsonb_build_array(d.primary_owner_user_id,d.responsible_unit_id)),'{}'::jsonb)
 into original from public.minutes_decisions d where d.minute_id=p_minute_id;
 result:=public._sync_minutes_decisions_before_units(p_minute_id,p_decisions,p_deleted_decision_ids);
 if result->>'success'='false' then return result; end if;
 for item in select value from jsonb_array_elements(p_decisions) where value ? 'related_unit_ids' loop
   decision:=(item->>'id')::uuid;
   select d.responsible_unit_id,d.primary_owner_user_id into strict responsible,lead_id
   from public.minutes_decisions d where d.id=decision and d.minute_id=p_minute_id for update;
   if not (item ? 'co_owners' and item ? 'related_people') and exists(
     select from private.decision_people where decision_id=decision
   ) then raise exception 'UPDATE_DECISION_CLIENT'; end if;
   staff:=coalesce(item->'co_owners','[]'::jsonb);
   readers:=coalesce(item->'related_people','{}'::jsonb);
   if item ? 'co_owners' and lead_id is not null
      and (original->(decision::text)) is distinct from jsonb_build_array(lead_id,responsible)
      and not exists(
      select from private.decision_candidates_v1(lead_id) where unit_id=responsible
   ) then raise exception 'DECISION_OWNER_UNIT_MISMATCH'; end if;
   delete from private.decision_reader_units where decision_id=decision;
   insert into private.decision_reader_units(decision_id,unit_id)
     select distinct decision,value::uuid from jsonb_array_elements_text(item->'related_unit_ids');
   -- Keep unchanged personal work across edits. Never copy it to another person.
   delete from private.decision_people p where p.decision_id=decision and
    (p.kind='related' or p.unit_id is distinct from responsible or not (staff ? p.person::text));
   for candidate in
     select responsible uid,x.value::uuid person_id,x.ord,'owner' kind
       from jsonb_array_elements_text(staff) with ordinality x(value,ord)
     union all
     select g.key::uuid,x.value::uuid,x.ord,'related'
       from jsonb_each(readers) g cross join lateral jsonb_array_elements_text(g.value) with ordinality x(value,ord)
   loop
     if (candidate.kind='owner' and (lead_id is null or candidate.person_id=lead_id))
       or (candidate.kind='related' and not exists(select from private.decision_reader_units
             where decision_id=decision and unit_id=candidate.uid))
       or not exists(select from private.decision_candidates_v1(candidate.person_id) where unit_id=candidate.uid)
       then raise exception 'DECISION_MEMBER_UNIT_MISMATCH'; end if;
     insert into private.decision_people(decision_id,unit_id,person,kind,ordinal)
       values(decision,candidate.uid,candidate.person_id,candidate.kind,candidate.ord)
       on conflict(decision_id,kind,unit_id,person) do update set ordinal=excluded.ordinal;
   end loop;
 end loop;
 return result;
end $$;
revoke all on function public._sync_minutes_decisions(uuid,jsonb,uuid[]) from public,anon,authenticated;

create or replace function public.update_decision_personal_task_v1(p_id uuid,p_version bigint,p_progress integer,p_note text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if private.is_current_session_fully_authorized() is not true or p_progress is null or p_progress not between 0 and 100
    or p_note is null or length(p_note)>2000 then return false; end if;
 update private.decision_people t set progress=p_progress,note=trim(p_note),version=t.version+1,updated_at=now()
 from public.minutes_decisions d join public.minutes m on m.id=d.minute_id
 where d.id=p_id and m.status='published' and t.decision_id=d.id and t.kind='owner'
   and t.person=auth.uid() and t.version=p_version and t.unit_id=d.responsible_unit_id
   and d.primary_owner_user_id<>auth.uid()
   and exists(select from private.decision_candidates_v1(auth.uid()) u where u.unit_id=t.unit_id);
 return found;
end $$;

create or replace function public.my_unit_decisions_v1() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'meeting',m.meeting_title_snapshot,'title',d.title,
   'related',private.decision_labels_v1(d.id),
   'lead',(select p.full_name from public.profiles p where p.user_id=d.primary_owner_user_id),
   'overall',d.progress_percent,
   'task',case when t.person is not null then jsonb_build_object('progress',t.progress,'note',t.note,'version',t.version) end,
   'description',d.description,'status',d.status,'due_date',d.due_date,
   'unit',coalesce(nullif(d.responsible_unit_name_snapshot,''),ou.name)) order by m.submitted_at desc,d.id),'[]'::jsonb)
 from public.minutes_decisions d join public.minutes m on m.id=d.minute_id
 left join public.org_units ou on ou.id=d.responsible_unit_id
 left join private.decision_people t on t.decision_id=d.id and t.kind='owner' and t.person=auth.uid()
   and t.unit_id=d.responsible_unit_id and d.primary_owner_user_id<>auth.uid()
   and exists(select from private.decision_candidates_v1(auth.uid()) active_unit where active_unit.unit_id=t.unit_id)
 where m.status='published' and private.is_current_session_fully_authorized()
 and (t.person is not null or exists (
   select from private.decision_people named
   join private.decision_candidates_v1(auth.uid()) scope on scope.unit_id=named.unit_id
   join private.decision_reader_units link on link.decision_id=named.decision_id and link.unit_id=named.unit_id
   where named.decision_id=d.id and named.kind='related' and named.person=auth.uid()
 ) or exists (
   select from private.decision_reader_units l
   join private.decision_candidates_v1(auth.uid()) member_unit on member_unit.unit_id=l.unit_id and member_unit.priority<=1
   where l.decision_id=d.id
 ))
$$;

notify pgrst,'reload schema';
commit;
