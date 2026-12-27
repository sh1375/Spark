-- Ephemeral, scoped account initiation and atomic attempt budgets. No PII or raw grants.
create table if not exists private.spark_account_start_rate (
  ip_hash text not null check(length(ip_hash)=64),
  window_id bigint not null,
  starts integer not null check(starts between 1 and 60),
  primary key(ip_hash,window_id)
);
create index if not exists spark_account_start_rate_window on private.spark_account_start_rate(window_id);
create table if not exists private.spark_account_flows (
  grant_hash text primary key check(length(grant_hash)=43),
  flow_hash text unique check(flow_hash is null or length(flow_hash)=43),
  kind text not null check(kind in ('register','reset')),
  stage text not null default 'start' check(stage in ('start','ready','challenge','verified','done')),
  grant_expires_at timestamptz not null,
  flow_expires_at timestamptz,
  challenge_id uuid,
  lease uuid,
  lease_until timestamptz,
  requests integer not null default 0 check(requests between 0 and 4),
  verifies integer not null default 0 check(verifies between 0 and 10),
  completes integer not null default 0 check(completes between 0 and 3)
);
create index if not exists spark_account_flows_expiry on private.spark_account_flows(coalesce(flow_expires_at,grant_expires_at));
alter table private.spark_account_start_rate enable row level security;
alter table private.spark_account_flows enable row level security;
revoke all on private.spark_account_start_rate,private.spark_account_flows from public,anon,authenticated,service_role;
