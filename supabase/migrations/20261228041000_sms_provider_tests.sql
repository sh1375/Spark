create schema if not exists spark_sms_test;
revoke all on schema spark_sms_test from public, anon, authenticated;
create table if not exists spark_sms_test.requests (
  request_id uuid primary key,
  actor uuid not null,
  provider_id uuid not null,
  operation text not null check (operation in ('connection','balance','send','delivery','profile','lines','templates','price')),
  state text not null default 'reserved',
  receipt text,
  code text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
alter table spark_sms_test.requests enable row level security;
revoke all on table spark_sms_test.requests from public, anon, authenticated;
create index if not exists spark_sms_test_provider_time on spark_sms_test.requests(provider_id,created_at desc);
create index if not exists spark_sms_test_actor_time on spark_sms_test.requests(actor,created_at desc);
create or replace function public.spark_sms_test_claim_service(p_actor uuid,p_provider uuid,p_request uuid,p_operation text,p_receipt text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare old spark_sms_test.requests%rowtype;
begin
  if p_actor is null or p_provider is null or p_request is null or p_operation not in ('connection','balance','send','delivery','profile','lines','templates','price') then raise exception 'invalid request' using errcode='22023';end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('spark-sms-test-provider:'||p_provider::text,0));
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('spark-sms-test-actor:'||p_actor::text,0));
  select * into old from spark_sms_test.requests where request_id=p_request;
  if found then
    if old.actor<>p_actor or old.provider_id<>p_provider or old.operation<>p_operation then raise exception 'request conflict' using errcode='PT409';end if;
    return jsonb_build_object('claimed',false,'state',case when old.state='reserved' then 'unknown' else old.state end,'receipt',old.receipt,'code',old.code);
  end if;
  if p_operation='delivery' and (p_receipt is null or p_receipt !~ '^[0-9]{1,20}$' or not exists(select 1 from spark_sms_test.requests where actor=p_actor and provider_id=p_provider and operation='send' and state='accepted' and receipt=p_receipt)) then
    raise exception 'receipt not available' using errcode='42501';
  end if;
  if exists(select 1 from spark_sms_test.requests where provider_id=p_provider and created_at > now()-interval '4 seconds') or
     (select count(*) from spark_sms_test.requests where actor=p_actor and created_at > now()-interval '1 minute')>=12 or
     (p_operation='send' and (select count(*) from spark_sms_test.requests where actor=p_actor and operation='send' and created_at > now()-interval '1 day')>=20) then
    raise exception 'rate limited' using errcode='PT429';
  end if;
  delete from spark_sms_test.requests where created_at < now()-interval '7 days';
  insert into spark_sms_test.requests(request_id,actor,provider_id,operation) values(p_request,p_actor,p_provider,p_operation);
  return jsonb_build_object('claimed',true);
end;
$$;
create or replace function public.spark_sms_test_finish_service(p_actor uuid,p_provider uuid,p_request uuid,p_state text,p_receipt text default null,p_code text default null)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_state not in ('accepted','ok','rejected','unknown','delivered','pending','failed','blocked') or (p_receipt is not null and p_receipt !~ '^[0-9]{1,20}$') or (p_code is not null and p_code !~ '^[A-Za-z0-9_-]{1,100}$') then raise exception 'invalid outcome' using errcode='22023';end if;
  update spark_sms_test.requests set state=p_state,receipt=p_receipt,code=p_code,finished_at=now() where request_id=p_request and actor=p_actor and provider_id=p_provider and state='reserved';
  return found;
end;
$$;
revoke all on function public.spark_sms_test_claim_service(uuid,uuid,uuid,text,text),public.spark_sms_test_finish_service(uuid,uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.spark_sms_test_claim_service(uuid,uuid,uuid,text,text),public.spark_sms_test_finish_service(uuid,uuid,uuid,text,text,text) to service_role;
notify pgrst,'reload schema';
