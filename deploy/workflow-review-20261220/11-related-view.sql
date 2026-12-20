begin;
create or replace function public.my_unit_decisions_v1() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'meeting',m.meeting_title_snapshot,'title',d.title,
   'related',private.decision_labels_v1(d.id),
   'lead',(select p.full_name from public.profiles p where p.user_id=d.primary_owner_user_id),
   'priority',d.priority,'meetingDate',m.meeting_date_snapshot,'followup',d.requires_followup,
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
 select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'name',trim(u.name),'manager',s.manager,
    'position',coalesce((
      select nullif(trim(op.title),'')
      from public.org_positions op join public.org_position_members om on om.position_id=op.id
      where om.user_id=auth.uid() and op.unit_id=u.id
        and coalesce(nullif(to_jsonb(om)->>'start_date','')::date,'-infinity'::date) <= (now() at time zone 'Asia/Tehran')::date
        and coalesce(nullif(to_jsonb(om)->>'end_date','')::date,'infinity'::date) >= (now() at time zone 'Asia/Tehran')::date
      order by om.is_primary desc nulls last,op.title limit 1
    ),(
      select coalesce(nullif(trim(op.title),''),case when p.primary_unit_id=u.id then nullif(trim(to_jsonb(p)->>'position'),'') end)
      from public.profiles p left join public.org_positions op on op.id=p.primary_position_id and op.unit_id=u.id
      where p.user_id=auth.uid()
        and not exists(select from public.org_position_members a where a.user_id=p.user_id and a.position_id=p.primary_position_id)
    ))) order by u.name,u.id),'[]'::jsonb)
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
