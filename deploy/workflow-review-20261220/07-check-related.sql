-- Run after 06 as a database operator. Read-only, no user names or phone numbers.
begin transaction read only;
with target as (
 select m.id minute_id,m.status,d.id decision_id,r.unit_id,u.name
 from public.minutes m join public.minutes_decisions d on d.minute_id=m.id
 left join private.decision_reader_units r on r.decision_id=d.id
 left join public.org_units u on u.id=r.unit_id
 where m.id::text like '0d87ad4%' or m.meeting_title_snapshot='تست پیامک دو'
), members as (
 select p.user_id,s.unit_id,s.source from public.profiles p
 cross join lateral private.direct_decision_units_v1(p.user_id) s
)
select t.*, (select count(*) from public.org_units u where trim(u.name)=trim(t.name)) same_name_units,
 count(distinct m.user_id) eligible_users,
 count(distinct m.user_id) filter(where m.source='manager') managers,
 count(distinct m.user_id) filter(where m.source='position') active_position_users,
 count(distinct m.user_id) filter(where m.source='primary') primary_profile_users
from target t left join members m on m.unit_id=t.unit_id
group by t.minute_id,t.status,t.decision_id,t.unit_id,t.name;
rollback;
