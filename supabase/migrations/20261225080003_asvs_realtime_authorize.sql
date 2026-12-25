-- A single trusted narrow RPC for the Realtime transport guard.
BEGIN;
CREATE OR REPLACE FUNCTION public.spark_realtime_authorize_v1()
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=''
AS $$
DECLARE v_state jsonb;
BEGIN
 IF auth.jwt()->>'role' IS DISTINCT FROM 'authenticated' OR NOT public.spark_session_is_live_v1() THEN
  RETURN jsonb_build_object('has_session',false,'access_level','BLOCKED');
 END IF;
 v_state:=public.get_my_auth_access_state_v3();
 IF v_state->>'access_level' IS DISTINCT FROM 'FULL'
    OR v_state->>'has_session' IS DISTINCT FROM 'true'
    OR v_state->>'user_id' IS DISTINCT FROM auth.uid()::text
    OR v_state->>'session_id' IS DISTINCT FROM auth.jwt()->>'session_id'
 THEN RETURN jsonb_build_object('has_session',false,'access_level','BLOCKED'); END IF;
 RETURN jsonb_build_object('has_session',true,'access_level','FULL','user_id',auth.uid(),'session_id',auth.jwt()->>'session_id');
END;
$$;
REVOKE ALL ON FUNCTION public.spark_realtime_authorize_v1() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.spark_realtime_authorize_v1() TO authenticated;
NOTIFY pgrst,'reload schema';
COMMIT;
