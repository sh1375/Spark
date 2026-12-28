\set ON_ERROR_STOP on
do $$ begin
  if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
  if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
  if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role; end if;
end $$;
\ir ../../supabase/migrations/20261228041000_sms_provider_tests.sql
do $$
declare a uuid:='00000000-0000-4000-8000-000000000001'; p uuid:='00000000-0000-4000-8000-000000000002'; r uuid:='00000000-0000-4000-8000-000000000003'; d uuid:='00000000-0000-4000-8000-000000000004'; v jsonb;
begin
 if has_function_privilege('authenticated','public.spark_sms_test_claim_service(uuid,uuid,uuid,text,text)','execute') then raise exception 'browser claim privilege';end if;
 if not has_function_privilege('service_role','public.spark_sms_test_claim_service(uuid,uuid,uuid,text,text)','execute') then raise exception 'service claim missing';end if;
 v:=public.spark_sms_test_claim_service(a,p,r,'send',null);if v->>'claimed'<>'true' then raise exception 'claim';end if;
 v:=public.spark_sms_test_claim_service(a,p,r,'send',null);if v->>'state'<>'unknown' then raise exception 'uncertain replay';end if;
 begin perform public.spark_sms_test_claim_service(a,p,d,'delivery','123');raise exception 'unowned delivery allowed';exception when insufficient_privilege then null;end;
 if not public.spark_sms_test_finish_service(a,p,r,'accepted','123',null) then raise exception 'finish';end if;
 v:=public.spark_sms_test_claim_service(a,p,r,'send',null);if v->>'receipt'<>'123' then raise exception 'replay receipt missing';end if;
 begin perform public.spark_sms_test_claim_service(a,p,d,'delivery','123');raise exception 'rate bound missing';exception when sqlstate 'PT429' then null;end;
 update spark_sms_test.requests set created_at=now()-interval '10 seconds' where request_id=r;
 v:=public.spark_sms_test_claim_service(a,p,d,'delivery','123');if v->>'claimed'<>'true' then raise exception 'delivery ownership';end if;
end $$;
