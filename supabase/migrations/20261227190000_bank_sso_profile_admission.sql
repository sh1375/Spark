-- The native Auth service receives only a boolean; no profile attributes or roles.
CREATE OR REPLACE FUNCTION auth.spark_bank_sso_active_profile(p_user_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=''
AS $$ SELECT EXISTS(SELECT 1 FROM public.profiles p WHERE p.user_id=p_user_id AND p.is_active IS TRUE) $$;
REVOKE ALL ON FUNCTION auth.spark_bank_sso_active_profile(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION auth.spark_bank_sso_active_profile(uuid) TO supabase_auth_admin;
