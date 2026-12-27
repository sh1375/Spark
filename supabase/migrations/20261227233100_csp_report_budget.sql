-- Anonymous browser telemetry has a shared, bounded admission budget.
-- A single row avoids creating unbounded counters when source IPs rotate.
create table if not exists private.spark_csp_report_budget_v1 (
  singleton boolean primary key default true check(singleton),
  window_start timestamptz not null,
  admitted integer not null check(admitted between 0 and 600)
);
alter table private.spark_csp_report_budget_v1 enable row level security;
revoke all on private.spark_csp_report_budget_v1 from public, anon, authenticated, service_role;
create or replace function public.spark_claim_csp_report_budget_v1(p_count integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  minute_start timestamptz := date_trunc('minute', clock_timestamp());
  accepted integer;
begin
  if p_count is null or p_count not between 1 and 20 then return false; end if;
  insert into private.spark_csp_report_budget_v1 as budget(singleton,window_start,admitted)
    values(true,minute_start,p_count)
    on conflict(singleton) do update set
      window_start=greatest(budget.window_start,excluded.window_start),
      admitted=case when budget.window_start<excluded.window_start then excluded.admitted
                    else budget.admitted+excluded.admitted end
    where budget.window_start<excluded.window_start or budget.admitted+excluded.admitted<=600
    returning admitted into accepted;
  return accepted is not null;
end
$$;
revoke all on function public.spark_claim_csp_report_budget_v1(integer) from public,anon,authenticated;
grant execute on function public.spark_claim_csp_report_budget_v1(integer) to service_role;
notify pgrst, 'reload schema';
