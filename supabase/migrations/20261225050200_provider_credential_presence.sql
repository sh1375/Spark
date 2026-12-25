-- Phase 1: additive presence flags, no credential values or grants changed.
-- Small configuration tables only; fail promptly if a conflicting lock exists.
do $$
begin
  perform set_config('lock_timeout','5s',true);
  alter table public.sms_providers
    add column api_key_configured boolean generated always as (coalesce(btrim(api_key), '') <> '') stored,
    add column username_configured boolean generated always as (coalesce(btrim(username), '') <> '') stored,
    add column password_configured boolean generated always as (coalesce(btrim(password), '') <> '') stored,
    add column token_configured boolean generated always as (coalesce(btrim(token), '') <> '') stored;
  alter table public.social_channel_configs
    add column bot_token_configured boolean generated always as (coalesce(btrim(bot_token), '') <> '') stored,
    add column webhook_secret_configured boolean generated always as (coalesce(btrim(webhook_secret), '') <> '') stored,
    add column redis_url_configured boolean generated always as (coalesce(btrim(redis_url), '') <> '') stored,
    add column ext_supabase_service_key_configured boolean generated always as (coalesce(btrim(ext_supabase_service_key), '') <> '') stored;
end
$$;
notify pgrst, 'reload schema';
