begin;
create table private.spark_model_config (
 singleton boolean primary key default true check(singleton),
 config jsonb not null, secret text, revision integer not null default 1,
 changed_by uuid, changed_at timestamptz not null default now()
);
insert into private.spark_model_config(config,secret)
select jsonb_build_object(
 'provider',coalesce(s.provider,'offline'),'endpoint','','model',coalesce(s.model,''),
 'enabled',coalesce(s.enabled,false),'temperature',0.2,'top_p',1,'output',1000,
 'context',32768,'history',6,'timeout',60,'json_mode',true,'memory',true,
 'daily',100000,'monthly',2000000,'requests',100,'rpm',10,
 'server_daily',5000000,'server_rpm',60,'concurrency',4,
 'days',jsonb_build_array(0,1,2,3,4,5,6),'start','00:00','end','00:00'),
 s.api_key
from (select 1) seed left join lateral
 (select * from public.spark_ai_settings order by updated_at desc limit 1) s on true;
-- Legacy clients must not read credentials or change the active settings.
revoke all on public.spark_ai_settings from public,anon,authenticated;
update public.spark_ai_settings set api_key='',enabled=false;

create table private.spark_model_limits (
 user_id uuid primary key references auth.users(id) on delete cascade,
 limits jsonb not null, changed_by uuid, changed_at timestamptz not null default now()
);
create table private.spark_model_calls (
 id uuid primary key default gen_random_uuid(), user_id uuid not null,
 started timestamptz not null default now(), deadline timestamptz not null,
 model text not null, state text not null default 'running',
 input_tokens integer not null, output_tokens integer not null, estimated boolean not null default true,
 latency integer
);
create index spark_calls_started on private.spark_model_calls(started);
create index spark_calls_user_time on private.spark_model_calls(user_id,started);
create index spark_running on private.spark_model_calls(deadline) where state='running';
revoke all on private.spark_model_calls,private.spark_model_limits,private.spark_model_config from public,anon,authenticated;

-- Only the authenticated Edge handler can call this RPC. Never accept actor IDs from the request body.
create function public.spark_model_control_v1(actor uuid, op text, payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 c private.spark_model_config; cfg jsonb; target uuid; reservation uuid;
 local_now timestamp := now() at time zone 'Asia/Tehran';
 day_start timestamptz := local_now::date at time zone 'Asia/Tehran';
 month_start timestamptz := date_trunc('month',local_now) at time zone 'Asia/Tehran';
 daily_used bigint; monthly_used bigint; count_today bigint; recent bigint;
 server_used bigint; server_recent bigint; active_count bigint; budget int;
 first_day date; last_day date; start_time time; end_time time; weekday int;
begin
 if actor is null then raise exception 'missing actor'; end if;
 if op='finish' then
   update private.spark_model_calls set state=payload->>'state',
    input_tokens=coalesce((payload->>'input')::int,input_tokens),
    output_tokens=coalesce((payload->>'output')::int,output_tokens),
    estimated=coalesce((payload->>'estimated')::boolean,true), latency=(payload->>'latency')::int
   where id=(payload->>'id')::uuid and user_id=actor and state='running';
   return '{}'::jsonb;
 end if;
 if op in ('reserve','save','limit') then
   perform pg_advisory_xact_lock(847195232);
 end if;
 select * into strict c from private.spark_model_config;
 cfg:=c.config;
 if op='settings' then
   return cfg||jsonb_build_object('has_key',coalesce(length(c.secret),0)>0,'revision',c.revision);
 elsif op='save' then
   if c.revision is distinct from (payload->>'revision')::int then return '{"error":"STALE"}'; end if;
   update private.spark_model_config set config=payload->'config', revision=revision+1,
    secret=case when payload->>'key' is not null then nullif(payload->>'key','')
      when cfg->>'provider'=payload->'config'->>'provider' and cfg->>'endpoint'=payload->'config'->>'endpoint' then c.secret end,
    changed_by=actor,changed_at=now();
   return '{"ok":true}';
 elsif op='limit' then
   target:=(payload->>'user_id')::uuid;
   if payload->'limits'='null'::jsonb then delete from private.spark_model_limits where user_id=target;
   else
    insert into private.spark_model_limits(user_id,limits,changed_by) values(target,payload->'limits',actor)
    on conflict(user_id) do update set limits=excluded.limits,changed_by=actor,changed_at=now();
   end if;
   return '{"ok":true}';
 elsif op='users' then
   return (select coalesce(jsonb_agg(x),'[]') from (
    select p.user_id,p.full_name,l.limits from public.profiles p left join private.spark_model_limits l using(user_id)
    where position(lower(coalesce(payload->>'search','')) in lower(coalesce(p.full_name,'')||' '||p.user_id::text))>0
    order by l.user_id is null,p.full_name,p.user_id limit 50 offset coalesce((payload->>'offset')::int,0)
   ) x);
 elsif op='report' then
   first_day:=(payload->>'from')::date; last_day:=(payload->>'to')::date;
   if first_day is null or last_day is null or last_day-first_day not between 0 and 365 then return '{"error":"RANGE"}'; end if;
   return (select coalesce(jsonb_agg(x),'[]') from (
    select t.user_id,p.full_name,t.model,count(*) requests,
     sum(t.input_tokens) input_tokens,sum(t.output_tokens) output_tokens,
     count(*) filter(where t.estimated) estimated,
     count(*) filter(where t.state='running' and t.deadline>now()) running,
     count(*) filter(where t.state='failed' or (t.state='running' and t.deadline<=now())) failed,
     round(avg(t.latency)) latency
    from private.spark_model_calls t left join public.profiles p using(user_id)
    where t.started >= (first_day::timestamp at time zone 'Asia/Tehran')
      and t.started < ((last_day+1)::timestamp at time zone 'Asia/Tehran')
    group by t.user_id,p.full_name,t.model order by sum(t.input_tokens+t.output_tokens) desc
   ) x);
 end if;
 cfg:=cfg||coalesce((select limits from private.spark_model_limits where user_id=actor),'{}'::jsonb);
 if op='runtime' then return cfg||jsonb_build_object('key',c.secret,'revision',c.revision); end if;
 if op='capacity' then
   return (select jsonb_build_object(
     'tokens',coalesce(sum(input_tokens+output_tokens) filter(where started>=day_start),0),
     'recent',count(*) filter(where started>now()-interval '1 minute'),
     'active',count(*) filter(where state='running' and deadline>now()),
     'failed',count(*) filter(where started>=day_start and (state='failed' or (state='running' and deadline<=now())))
   ) from private.spark_model_calls where started>=least(day_start,now()-interval '5 minutes'));
 end if;
 if op not in ('reserve','status') then raise exception 'unknown operation'; end if;
 select coalesce(sum(input_tokens+output_tokens) filter(where started>=day_start),0),
   coalesce(sum(input_tokens+output_tokens) filter(where started>=month_start),0),
   count(*) filter(where started>=day_start), count(*) filter(where started>now()-interval '1 minute')
 into daily_used,monthly_used,count_today,recent from private.spark_model_calls
 where user_id=actor and started>=least(month_start,now()-interval '1 minute');
 if op='status' then
   return jsonb_build_object('enabled',(cfg->>'enabled')::boolean and not coalesce((cfg->>'blocked')::boolean,false),
     'used',daily_used,'daily',cfg->'daily','monthly_used',monthly_used,'monthly',cfg->'monthly',
     'requests',count_today,'limit',cfg->'requests');
 end if;
 if c.revision is distinct from (payload->>'revision')::int then return '{"error":"STALE"}'; end if;
 if coalesce((cfg->>'blocked')::boolean,false) then return '{"error":"BLOCKED"}'; end if;
 if not coalesce((payload->>'test')::boolean,false) then
   if not (cfg->>'enabled')::boolean then return '{"error":"AI_NOT_CONFIGURED"}'; end if;
   start_time:=(cfg->>'start')::time; end_time:=(cfg->>'end')::time;
   weekday:=extract(dow from local_now)::int;
   if start_time>end_time and local_now::time<end_time then weekday:=(weekday+6)%7; end if;
   if not (cfg->'days' @> jsonb_build_array(weekday)) or
     (start_time<end_time and (local_now::time<start_time or local_now::time>=end_time)) or
     (start_time>end_time and local_now::time>=end_time and local_now::time<start_time)
     then return '{"error":"SCHEDULE"}'; end if;
 end if;
 select coalesce(sum(input_tokens+output_tokens) filter(where started>=day_start),0),
   count(*) filter(where started>now()-interval '1 minute'),
   count(*) filter(where state='running' and deadline>now())
 into server_used,server_recent,active_count from private.spark_model_calls
 where started>=least(day_start,now()-interval '5 minutes');
 budget:=(payload->>'input')::int+(payload->>'output')::int;
 if budget>(cfg->>'context')::int then return '{"error":"CONTEXT"}'; end if;
 if daily_used+budget>(cfg->>'daily')::bigint or monthly_used+budget>(cfg->>'monthly')::bigint
   or count_today>=(cfg->>'requests')::int or recent>=(cfg->>'rpm')::int then return '{"error":"QUOTA"}'; end if;
 if server_used+budget>(cfg->>'server_daily')::bigint or server_recent>=(cfg->>'server_rpm')::int
    or active_count>=(cfg->>'concurrency')::int then return '{"error":"BUSY"}'; end if;
 insert into private.spark_model_calls(user_id,deadline,model,input_tokens,output_tokens)
 values(actor,now()+make_interval(secs=>(cfg->>'timeout')::int+10),cfg->>'model',(payload->>'input')::int,(payload->>'output')::int)
 returning id into reservation;
 return jsonb_build_object('id',reservation);
end $$;
revoke all on function public.spark_model_control_v1(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.spark_model_control_v1(uuid,text,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
