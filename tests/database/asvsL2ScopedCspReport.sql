-- Run only against an isolated disposable database. All changes roll back.
begin;
do $$ begin
  if to_regclass('public.csp_violations') is not null then
    raise exception 'CSP fixture requires an isolated database';
  end if;
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
end $$;
create schema if not exists private;
create table public.csp_violations(
  document_uri text,referrer text,blocked_uri text,violated_directive text,effective_directive text,
  original_policy text,disposition text,status_code integer,source_file text,line_number integer,
  column_number integer,raw_report jsonb,
  check(line_number is distinct from 13) -- synthetic failure after budget claim
);
grant usage on schema public to anon,authenticated,service_role;
grant insert,select on public.csp_violations to public, anon;
\ir ../../supabase/migrations/20261227233100_csp_report_budget.sql
\ir ../../supabase/migrations/20261228094500_csp_scoped_report_ingress.sql
create function pg_temp.sample_csp() returns jsonb language sql immutable as $$
 select '{"document_uri":"https://app.test","referrer":null,"blocked_uri":"https://cdn.test:8443","violated_directive":"script-src","effective_directive":"script-src-elem","original_policy":null,"disposition":"enforce","status_code":200,"source_file":"wss://[2001:db8::1]:8080","line_number":3,"column_number":4}'::jsonb
$$;
do $$ begin
  assert has_function_privilege('anon','public.spark_submit_csp_reports_v1(jsonb)','execute');
  assert not has_function_privilege('anon','public.spark_claim_csp_report_budget_v1(integer)','execute');
  assert not has_function_privilege('authenticated','public.spark_submit_csp_reports_v1(jsonb)','execute');
  assert not has_function_privilege('service_role','public.spark_submit_csp_reports_v1(jsonb)','execute');
  assert not has_table_privilege('anon','public.csp_violations','select');
  assert not has_table_privilege('anon','public.csp_violations','insert');
  assert not has_table_privilege('anon','private.spark_csp_report_budget_v1','select');
  assert not has_table_privilege('anon','private.spark_csp_report_budget_v1','update');
end $$;
set local role anon;
do $$
declare good jsonb := pg_temp.sample_csp(); bad jsonb; item text;
begin
  assert public.spark_submit_csp_reports_v1(jsonb_build_array(good));
  assert public.spark_submit_csp_reports_v1(jsonb_build_array(good || '{"blocked_uri":"inline"}'));
  foreach item in array array['https://user:token@app.test','https://app.test/token','https://app.test?token=1',
    'https://app.test#token','https://app.test/%2e','https://%61pp.test','https://app.test:443',
    'https://app.test:0001','https://app.test:65536','https://[a:b:c:d:e:f:g:h]',
    'https://[abcd]','https://app.test:1/path','https://app.test' || chr(10), 'data:text/html,secret',
    'javascript:token','https://app.test' || repeat('x',300)] loop
      assert not public.spark_submit_csp_reports_v1(jsonb_build_array(good || jsonb_build_object('document_uri',item))), item;
  end loop;
  foreach bad in array array[
    good || '{"raw_report":{"token":"secret"}}',
    good - 'original_policy',
    good || '{"original_policy":"script-src nonce-secret"}',
    good || '{"violated_directive":"script-src nonce-secret"}',
    good || '{"effective_directive":"script-src abc"}',
    good || '{"blocked_uri":{"token":"secret"}}',
    good || '{"status_code":2147483648}',
    good || '{"status_code":1.5}',
    good || '{"status_code":-1}',
    good || '{"line_number":"1"}',
    good || '{"disposition":"secret"}',
    good || '{"violated_directive":null,"effective_directive":null,"blocked_uri":null}',
    '[]'::jsonb, 'null'::jsonb
  ] loop
    assert not public.spark_submit_csp_reports_v1(jsonb_build_array(bad)), bad::text;
  end loop;
  assert not public.spark_submit_csp_reports_v1('{}');
  assert not public.spark_submit_csp_reports_v1('[]');
  assert not public.spark_submit_csp_reports_v1((select jsonb_agg(good) from generate_series(1,21)));
  assert not public.spark_submit_csp_reports_v1(jsonb_build_array(good || jsonb_build_object('document_uri',repeat('x',70000))));
  begin
    perform raw_report from public.csp_violations;
    raise exception 'anon unexpectedly read raw table';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.csp_violations(raw_report) values('{"forbidden":"raw"}');
    raise exception 'anon unexpectedly inserted raw table';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.spark_claim_csp_report_budget_v1(1);
    raise exception 'anon unexpectedly called legacy budget directly';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
do $$ begin
  assert (select count(*)=2 from public.csp_violations);
  assert (select admitted=2 from private.spark_csp_report_budget_v1);
  assert (select bool_and(raw_report=pg_temp.sample_csp() or raw_report=pg_temp.sample_csp() || '{"blocked_uri":"inline"}') from public.csp_violations);
end $$;
-- Future fixture timestamp makes the existing monotonic budget test stable
-- across minute boundaries. A constraint failure must roll back the claim.
update private.spark_csp_report_budget_v1 set window_start=clock_timestamp()+interval '1 hour',admitted=0;
set local role anon;
do $$
declare good jsonb:=pg_temp.sample_csp(); batch jsonb;
begin
  begin
    perform public.spark_submit_csp_reports_v1(jsonb_build_array(good,good || '{"line_number":13}'));
    raise exception 'synthetic constraint should have failed';
  exception when check_violation then null;
  end;
end $$;
reset role;
do $$ begin
  assert (select count(*)=2 from public.csp_violations), 'failed batch inserted partial rows';
  assert (select admitted=0 from private.spark_csp_report_budget_v1), 'failed batch consumed budget';
end $$;
set local role anon;
do $$
declare batch jsonb:=(select jsonb_agg(pg_temp.sample_csp()) from generate_series(1,20));
begin
  for i in 1..30 loop assert public.spark_submit_csp_reports_v1(batch); end loop;
  assert not public.spark_submit_csp_reports_v1(batch), 'direct RPC exceeded budget';
  assert not public.spark_submit_csp_reports_v1(jsonb_build_array(pg_temp.sample_csp())), 'direct RPC exceeded budget using one report';
end $$;
reset role;
do $$ begin
  assert (select admitted=600 from private.spark_csp_report_budget_v1);
  assert (select count(*)=602 from public.csp_violations);
end $$;
rollback;
