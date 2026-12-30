-- ASVS v5.0.0 V14.2.7: configurable, bounded expiry for normalized CSP telemetry.
-- This migration DOES NOT delete any existing rows, enable a policy or schedule
-- a cleanup job. Historical records remain outside automated expiry until the
-- bank's data owner separately classifies them.
alter table public.csp_violations
  add column if not exists spark_retention_received_at timestamptz;
-- Adding the default separately deliberately leaves the historical rows NULL.
alter table public.csp_violations
  alter column spark_retention_received_at set default clock_timestamp();

create index if not exists spark_csp_retention_received_idx
  on public.csp_violations(spark_retention_received_at)
  where spark_retention_received_at is not null;

create table if not exists private.spark_ephemeral_retention_policy_v1 (
  singleton boolean primary key default true check(singleton),
  csp_expiry_enabled boolean not null default false,
  csp_retention_days integer not null default 90
    check(csp_retention_days between 30 and 730)
);
alter table private.spark_ephemeral_retention_policy_v1 enable row level security;
revoke all on private.spark_ephemeral_retention_policy_v1 from public, anon, authenticated, service_role;
insert into private.spark_ephemeral_retention_policy_v1(singleton)
values(true) on conflict(singleton) do nothing;

-- DBA-only policy. No caller-supplied SQL identifiers, arbitrary table names,
-- timestamps, or date expressions. The only retention target is normalized
-- browser CSP telemetry received after this migration. An operator must both
-- enable expiry and explicitly request a write to remove an expired batch.
create or replace function private.spark_expire_csp_reports_v1(
  p_apply boolean default false,
  p_batch integer default 1000
)
returns table(policy_enabled boolean, eligible_in_batch integer, removed integer, busy boolean)
language plpgsql
security invoker
set search_path = pg_catalog
set lock_timeout = '2s'
as $retention$
declare
  configured private.spark_ephemeral_retention_policy_v1%rowtype;
  cutoff timestamptz;
  affected integer := 0;
begin
  if p_apply is null or p_batch is null or p_batch not between 1 and 1000 then
    raise exception 'INVALID_RETENTION_REQUEST' using errcode='22023';
  end if;
  if not pg_try_advisory_xact_lock(hashtext('spark-ephemeral-retention-v1'), hashtext('csp-reports')) then
    return query select false,0,0,true;
    return;
  end if;

  select * into configured
  from private.spark_ephemeral_retention_policy_v1
  where singleton = true
  for share;
  if not found then
    return query select false,0,0,false;
    return;
  end if;
  cutoff := clock_timestamp() - make_interval(days => configured.csp_retention_days);

  if not p_apply or not configured.csp_expiry_enabled then
    select count(*)::integer into affected
    from (
      select 1 from public.csp_violations
      where spark_retention_received_at < cutoff
      order by spark_retention_received_at asc
      limit p_batch
    ) as candidates;
    -- The preview reports only a count, never individual reports.
    return query select configured.csp_expiry_enabled,affected,0,false;
    return;
  end if;

  with candidates as (
    select tableoid as relation_oid, ctid as row_tid
    from public.csp_violations
    where spark_retention_received_at < cutoff
    order by spark_retention_received_at asc
    for update skip locked
    limit p_batch
  )
  delete from public.csp_violations as report
  using candidates
  where report.tableoid=candidates.relation_oid and report.ctid=candidates.row_tid;
  get diagnostics affected = row_count;
  return query select true,affected,affected,false;
end
$retention$;

-- No application API (including service-role PostgREST) may operate this
-- retention function. A separately authorized database owner can arrange
-- scheduling only after approval and reviewing the non-destructive preview.
revoke all on function private.spark_expire_csp_reports_v1(boolean,integer)
  from public, anon, authenticated, service_role;
