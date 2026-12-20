-- Apply after 09. Selection follows unit and reporting hierarchies.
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
   -- An immediate supervisor may hold a post in a different unit.
   -- Rank 3 is selectable, but never confers unit-wide read permission.
   union select child.unit_id,3 from positions supervisor
     join public.org_positions child on child.parent_position_id=supervisor.id
     where child.unit_id is not null
   union select unit_id,2 from reporting where unit_id is not null
 ), tree as (
   select id,rank_no from seeds
   union
   select parent.id,2 from tree child join public.org_units u on u.id=child.id
   join public.org_units parent on parent.id::text=coalesce(nullif(to_jsonb(u)->>'parent_unit_id',''),to_jsonb(u)->>'parent_id')
   where child.rank_no<>3
 )
 select id,min(rank_no) from tree where id is not null group by id
$$;
revoke all on function private.decision_candidates_v1(uuid) from public,anon,authenticated;

create or replace function public.decision_directory_v1() returns jsonb
language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_object_agg(unit_id,ids),'{}'::jsonb) from (
   select u.unit_id,jsonb_agg(p.user_id order by case u.priority when 0 then 0 when 3 then 1 else u.priority+1 end,p.full_name,p.user_id) ids
   from public.profiles_public p cross join lateral private.decision_candidates_v1(p.user_id) u
   where private.is_current_session_fully_authorized() and u.unit_id is not null group by u.unit_id
 ) directory
$$;

revoke all on function public.decision_directory_v1() from public,anon;
grant execute on function public.decision_directory_v1() to authenticated;
notify pgrst,'reload schema';
commit;
