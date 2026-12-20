begin;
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
notify pgrst,'reload schema';
commit;
