-- Isolated test DB only. Never invoke a provider.
begin;
set local plpgsql.check_asserts=on;
do $$
declare
 a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); cfg jsonb; ticket jsonb; plan jsonb;
begin
 insert into auth.users(id) values(a),(b);
 assert not has_function_privilege('authenticated','public.spark_model_control_v1(uuid,text,jsonb)','execute');
 cfg:=public.spark_model_control_v1(a,'settings');
 assert not cfg ? 'key';
 cfg:=cfg||'{"enabled":true,"concurrency":1,"requests":1,"server_daily":5000000,"days":[0,1,2,3,4,5,6],"start":"00:00","end":"00:00"}';
 perform public.spark_model_control_v1(a,'save',jsonb_build_object('revision',cfg->'revision','config',cfg));
 plan:=jsonb_build_object('revision',(cfg->>'revision')::int+1,'input',100,'output',200);
 ticket:=public.spark_model_control_v1(a,'reserve',plan);
 assert ticket ? 'id';
 assert (public.spark_model_control_v1(a,'capacity')->>'active')::int=1;
 assert public.spark_model_control_v1(b,'reserve',plan)->>'error'='BUSY';
 perform public.spark_model_control_v1(a,'finish',ticket||'{"state":"ok","input":25,"output":42,"estimated":false,"latency":100}');
 assert public.spark_model_control_v1(a,'status')->>'used'='67';
 assert public.spark_model_control_v1(a,'reserve',plan)->>'error'='QUOTA';
 perform public.spark_model_control_v1(a,'limit',jsonb_build_object('user_id',b,'limits','{"blocked":true}'::jsonb));
 assert public.spark_model_control_v1(b,'reserve',plan)->>'error'='BLOCKED';
 perform public.spark_model_control_v1(a,'limit',jsonb_build_object('user_id',b,'limits',null));
 assert public.spark_model_control_v1(b,'reserve',plan) ? 'id';
 cfg:=public.spark_model_control_v1(a,'settings');
 perform public.spark_model_control_v1(a,'save',jsonb_build_object('revision',cfg->'revision','config',cfg||jsonb_build_object('days',jsonb_build_array((extract(dow from now() at time zone 'Asia/Tehran')::int+2)%7))));
 plan:=plan||jsonb_build_object('revision',(cfg->>'revision')::int+1);
 assert public.spark_model_control_v1(b,'reserve',plan)->>'error'='SCHEDULE';
 perform public.spark_model_control_v1(a,'users');
 perform public.spark_model_control_v1(a,'report',jsonb_build_object('from',current_date-1,'to',current_date+1));
end $$;
rollback;
