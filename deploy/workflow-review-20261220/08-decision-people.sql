-- Requires 02 and 06. Apply before deploying the matching frontend.
begin;
create table if not exists private.decision_people (
 decision_id uuid not null references public.minutes_decisions(id) on delete cascade,
 unit_id uuid not null references public.org_units(id) on delete cascade,
 person uuid not null, kind text not null check(kind in ('owner','related')),
 ordinal integer not null, progress integer not null default 0 check(progress between 0 and 100),
 note text not null default '', version bigint not null default 0, updated_at timestamptz,
 primary key(decision_id,kind,unit_id,person)
);
create unique index if not exists decision_single_personal_task on private.decision_people(decision_id,person) where kind='owner';
create index if not exists decision_people_by_person on private.decision_people(person,decision_id);
revoke all on private.decision_people from public,anon,authenticated;

create or replace function public.decision_directory_v1() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_object_agg(unit_id,ids),'{}'::jsonb) from (
   select u.unit_id,jsonb_agg(distinct p.user_id) ids
   from public.profiles_public p cross join lateral private.direct_decision_units_v1(p.user_id) u
   where private.is_current_session_fully_authorized() and u.unit_id is not null group by u.unit_id
 ) directory
$$;

create or replace function public.decision_people_v1(p_minute_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_object_agg(d.id,jsonb_build_object(
   'owners',coalesce((select jsonb_agg(p.person order by p.ordinal) from private.decision_people p
       where p.decision_id=d.id and p.kind='owner'),'[]'::jsonb),
   'related',coalesce((select jsonb_object_agg(unit_id,ids) from (
       select unit_id,jsonb_agg(person order by ordinal) ids from private.decision_people
       where decision_id=d.id and kind='related' group by unit_id
   ) grouped),'{}'::jsonb)
 )),'{}'::jsonb)
 from public.minutes_decisions d join public.minutes m on m.id=d.minute_id
 where m.id=p_minute_id and private.is_current_session_fully_authorized()
 and (public.is_current_user_admin() or auth.uid() in (m.created_by_user_id,m.secretary_user_id,m.chair_user_id))
$$;

create or replace function public._sync_minutes_decisions(p_minute_id uuid,p_decisions jsonb,p_deleted_decision_ids uuid[] default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb; item jsonb; decision uuid; responsible uuid; lead_id uuid; candidate record; staff jsonb; readers jsonb;
begin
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
   if item ? 'co_owners' and lead_id is not null and not exists(
      select from private.direct_decision_units_v1(lead_id) where unit_id=responsible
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
       or not exists(select from private.direct_decision_units_v1(candidate.person_id) where unit_id=candidate.uid)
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
   and exists(select from private.direct_decision_units_v1(auth.uid()) u where u.unit_id=t.unit_id);
 return found;
end $$;

create or replace function private.decision_labels_v1(p_id uuid) returns text
language sql stable security definer set search_path='' as $$
 select nullif(concat_ws('؛ ',
   (select 'همکاران مسئول‌: '||string_agg(p.full_name,'، ' order by t.ordinal)
      from private.decision_people t join public.profiles p on p.user_id=t.person
      where t.decision_id=p_id and t.kind='owner'),
   (select string_agg(u.name||coalesce(' ('||names.people||')',''),'، ' order by u.name,u.id)
      from private.decision_reader_units r join public.org_units u on u.id=r.unit_id
      left join lateral (select string_agg(p.full_name,'، ' order by t.ordinal) people
       from private.decision_people t join public.profiles p on p.user_id=t.person
       where t.decision_id=p_id and t.kind='related' and t.unit_id=r.unit_id) names on true
      where r.decision_id=p_id)
 ),'')
$$;
revoke all on function private.decision_labels_v1(uuid) from public,anon,authenticated;

create or replace function public.visible_decision_units_v1(p_minute_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 with visible as (
   select item->>'id' id from public.get_minutes_decisions_for_view(p_minute_id) v
   cross join lateral jsonb_array_elements(case when jsonb_typeof(to_jsonb(v))='array'
     then to_jsonb(v) else jsonb_build_array(to_jsonb(v)) end) item
   where private.is_current_session_fully_authorized()
 )
 select coalesce(jsonb_object_agg(d.id,private.decision_labels_v1(d.id)),'{}'::jsonb)
 from public.minutes_decisions d where d.minute_id=p_minute_id and d.id::text in (select id from visible)
$$;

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
   and exists(select from private.direct_decision_units_v1(auth.uid()) active_unit where active_unit.unit_id=t.unit_id)
 where m.status='published' and private.is_current_session_fully_authorized()
 and (t.person is not null or exists (
   select from private.decision_reader_units l
   join private.direct_decision_units_v1(auth.uid()) member_unit on member_unit.unit_id=l.unit_id
   where l.decision_id=d.id
 ))
$$;

revoke all on function public.decision_directory_v1(),public.decision_people_v1(uuid),public.update_decision_personal_task_v1(uuid,bigint,integer,text) from public,anon;
grant execute on function public.decision_directory_v1(),public.decision_people_v1(uuid),public.update_decision_personal_task_v1(uuid,bigint,integer,text) to authenticated;
notify pgrst,'reload schema';
commit;
