-- Caller-scoped link issuance. Keep bot credentials and the service-only
-- consume RPC private. The SQL operation cannot accept another actor or
-- caller-chosen token. Issuance and reuse serialize per account.
BEGIN;
CREATE OR REPLACE FUNCTION public.issue_my_telegram_link_v1()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_bot text;
  v_active boolean;
  v_token text;
  v_expires timestamptz;
BEGIN
  IF v_user IS NULL OR NOT coalesce(private.is_current_session_fully_authorized(),false) THEN
    RAISE EXCEPTION 'AUTH_ACCESS_RESTRICTED' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('telegram-link:' || v_user::text,0));
  SELECT c.bot_username, c.is_active INTO v_bot,v_active
    FROM public.social_channel_configs c WHERE c.channel = 'telegram';
  IF v_active IS DISTINCT FROM true THEN
    RETURN jsonb_build_object('ok',false,'code','TELEGRAM_DISABLED');
  END IF;
  v_bot := pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(v_bot,'')), '^@',''));
  IF v_bot !~ '^[A-Za-z0-9_]{3,32}$' THEN
    RETURN jsonb_build_object('ok',false,'code','TELEGRAM_CONFIG_INVALID');
  END IF;
  SELECT t.token,t.expires_at INTO v_token,v_expires
    FROM public.telegram_link_tokens t
    WHERE t.user_id = v_user AND t.used = false
      AND t.expires_at > pg_catalog.clock_timestamp()
      AND t.token ~ '^[0-9a-f]{32}
    ORDER BY t.created_at DESC LIMIT 1;
  IF v_token IS NULL THEN
    -- UUIDv4 yields 122 random bits; preserve historical 32-hex token format.
    v_token := pg_catalog.replace(pg_catalog.gen_random_uuid()::text,'-','');
    v_expires := pg_catalog.clock_timestamp() + interval '10 minutes';
    INSERT INTO public.telegram_link_tokens(token,user_id,expires_at)
      VALUES (v_token,v_user,v_expires);
  END IF;
  RETURN jsonb_build_object('ok',true,'bot_username',v_bot,'token',v_token,'expires_at',v_expires);
END
$function$;
REVOKE ALL ON FUNCTION public.issue_my_telegram_link_v1() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.issue_my_telegram_link_v1() TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;

    ORDER BY t.created_at DESC LIMIT 1;
  IF v_token IS NULL THEN
    -- UUIDv4 yields 122 random bits; preserve historical 32-hex token format.
    v_token := pg_catalog.replace(pg_catalog.gen_random_uuid()::text,'-','');
    v_expires := pg_catalog.clock_timestamp() + interval '10 minutes';
    INSERT INTO public.telegram_link_tokens(token,user_id,expires_at)
      VALUES (v_token,v_user,v_expires);
  END IF;
  RETURN jsonb_build_object('ok',true,'bot_username',v_bot,'token',v_token,'expires_at',v_expires);
END
$function$;
REVOKE ALL ON FUNCTION public.issue_my_telegram_link_v1() FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.issue_my_telegram_link_v1() TO authenticated;
NOTIFY pgrst, 'reload schema';
COMMIT;
