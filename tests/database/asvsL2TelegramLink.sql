-- Synthetic fixture only; no real user data.
\set ON_ERROR_STOP on
begin;
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql as $$select nullif(current_setting('spark.fixture_actor',true),'')::uuid$$;
create function private.is_current_session_fully_authorized() returns boolean language sql as $$select coalesce(current_setting('spark.fixture_full',true)='yes',false)$$;
create table public.social_channel_configs(channel text primary key, bot_username text, is_active boolean);
create table public.telegram_link_tokens(token text primary key,user_id uuid not null,expires_at timestamptz not null,used boolean not null default false,created_at timestamptz not null default now());
insert into public.social_channel_configs values ('telegram','@fixture_bot',true);
\ir ../../supabase/migrations/20261227233000_asvs_l2_telegram_self_link.sql
do $$
declare first jsonb; second jsonb;
begin
  if has_function_privilege('anon','public.issue_my_telegram_link_v1()','execute') then raise exception 'anon grant'; end if;
  if has_function_privilege('service_role','public.issue_my_telegram_link_v1()','execute') then raise exception 'service role grant'; end if;
  if not has_function_privilege('authenticated','public.issue_my_telegram_link_v1()','execute') then raise exception 'missing authorized grant'; end if;
  perform set_config('spark.fixture_actor','10000000-0000-4000-8000-000000000001',true);
  perform set_config('spark.fixture_full','no',true);
  begin
    perform public.issue_my_telegram_link_v1();
    raise exception 'non-full session admitted';
  exception when insufficient_privilege then null;end;
  perform set_config('spark.fixture_full','yes',true);
  first:=public.issue_my_telegram_link_v1();second:=public.issue_my_telegram_link_v1();
  if (first->>'token') !~ '^[0-9a-f]{32}$' or first->>'token' is distinct from second->>'token' then raise exception 'invalid token reuse';end if;
  perform set_config('spark.fixture_actor','10000000-0000-4000-8000-000000000002',true);
  second:=public.issue_my_telegram_link_v1();
  if first->>'token'=second->>'token' then raise exception 'cross-account token reused';end if;
end $$;
rollback;
