-- Phase 1: additive flags only, no browser privilege changes.
do $$ begin
  perform set_config('lock_timeout','5s',true);
  alter table public.hr_sso_config
    add column if not exists api_key_configured boolean generated always as (coalesce(length(api_key),0)>0) stored,
    add column if not exists client_secret_configured boolean generated always as (coalesce(length(client_secret),0)>0) stored;
end $$;
notify pgrst, 'reload schema';
