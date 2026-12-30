-- Bound application-side call signaling before issuing provider requests or
-- accepting authenticated external notifications. Provider-hosted media/TURN
-- availability remains the provider's operational responsibility.
create table if not exists private.spark_call_signal_global_v1 (
  scope text primary key check(scope in ('daily','bridge_invite','bridge_decision')),
  window_start timestamptz not null,
  admitted integer not null check(admitted between 0 and 2400)
);
create table if not exists private.spark_call_signal_principal_v1 (
  scope text not null check(scope in ('daily','bridge_invite','bridge_decision')),
  principal uuid not null,
  window_start timestamptz not null,
  admitted integer not null check(admitted between 1 and 90),
  primary key(scope, principal)
);
alter table private.spark_call_signal_global_v1 enable row level security;
alter table private.spark_call_signal_principal_v1 enable row level security;
revoke all on private.spark_call_signal_global_v1, private.spark_call_signal_principal_v1
  from public, anon, authenticated, service_role;
create or replace function public.spark_claim_call_signaling_budget_v1(p_scope text, p_principal uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  minute_start timestamptz;
  stored_start timestamptz;
  global_used integer;
  principal_used integer;
  global_limit integer;
  principal_limit integer;
begin
  if p_principal is null or p_scope is null then return false; end if;
  case p_scope
    when 'daily' then global_limit := 1200; principal_limit := 20;
    when 'bridge_invite' then global_limit := 600; principal_limit := 15;
    when 'bridge_decision' then global_limit := 2400; principal_limit := 90;
    else return false;
  end case;
  insert into private.spark_call_signal_global_v1(scope,window_start,admitted)
    values(p_scope,date_trunc('minute',clock_timestamp()),0)
    on conflict(scope) do nothing;
  -- Serialize reservations per scope. Denied callers cannot use up the global
  -- budget or create unbounded principal rows. Expiration occurs under the lock.
  select window_start,admitted into stored_start,global_used
    from private.spark_call_signal_global_v1 where scope=p_scope for update;
  minute_start := greatest(stored_start,date_trunc('minute',clock_timestamp()));
  if minute_start > stored_start then
    delete from private.spark_call_signal_principal_v1 where scope=p_scope;
    update private.spark_call_signal_global_v1 set window_start=minute_start,admitted=0 where scope=p_scope;
    global_used := 0;
  end if;
  if global_used >= global_limit then return false; end if;
  select admitted into principal_used from private.spark_call_signal_principal_v1
    where scope=p_scope and principal=p_principal;
  if coalesce(principal_used,0) >= principal_limit then return false; end if;
  insert into private.spark_call_signal_principal_v1(scope,principal,window_start,admitted)
    values(p_scope,p_principal,minute_start,1)
    on conflict(scope,principal) do update set admitted=spark_call_signal_principal_v1.admitted+1;
  update private.spark_call_signal_global_v1 set admitted=admitted+1 where scope=p_scope;
  return true;
end
$$;
revoke all on function public.spark_claim_call_signaling_budget_v1(text,uuid) from public, anon, authenticated, service_role;
grant execute on function public.spark_claim_call_signaling_budget_v1(text,uuid) to service_role;
notify pgrst,'reload schema';
