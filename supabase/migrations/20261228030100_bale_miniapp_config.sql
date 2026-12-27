-- MiniApp metadata is public integration metadata, not an external credential.
-- Store it separately from social bot credentials; direct table access is blocked.
create table if not exists public.bale_miniapp_config (
  singleton boolean primary key default true check (singleton),
  bot_username text not null,
  target_url text not null,
  button_text text not null,
  short_name text not null default '',
  updated_at timestamptz not null default now(),
  updated_by uuid not null
);
alter table public.bale_miniapp_config enable row level security;
revoke all on public.bale_miniapp_config from public, anon, authenticated, service_role;

create or replace function public.bale_miniapp_settings_v1(p_config jsonb default null)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  saved public.bale_miniapp_config%rowtype;
  v_bot text;
  v_url text;
  v_text text;
  v_short text;
begin
  -- Same admin-only gate as the current messenger proxy, plus full auth.
  if actor is null
     or coalesce(to_jsonb(public.get_my_auth_access_state())->>'access_level','') <> 'FULL'
     or not exists (
       select 1 from public.profiles p where p.user_id = actor and p.is_admin is true
     )
  then
    raise exception 'permission denied' using errcode = '42501';
  end if;

  if p_config is not null then
    if jsonb_typeof(p_config) <> 'object' then
      raise exception 'invalid miniapp settings' using errcode = '22023';
    end if;
    if octet_length(p_config::text) > 2048
       or (select count(*) from jsonb_object_keys(p_config)) <> 4
       or exists (select 1 from jsonb_object_keys(p_config) as k(key)
                  where k.key not in ('bot_username','target_url','button_text','short_name'))
       or jsonb_typeof(p_config->'bot_username') is distinct from 'string'
       or jsonb_typeof(p_config->'target_url') is distinct from 'string'
       or jsonb_typeof(p_config->'button_text') is distinct from 'string'
       or jsonb_typeof(p_config->'short_name') is distinct from 'string'
    then
      raise exception 'invalid miniapp settings' using errcode = '22023';
    end if;
    v_bot := btrim(p_config->>'bot_username');
    v_url := btrim(p_config->>'target_url');
    v_text := btrim(p_config->>'button_text');
    v_short := btrim(p_config->>'short_name');
    if v_bot !~ '^[A-Za-z0-9_]{1,64}$'
       or v_short !~ '^[A-Za-z0-9_]{0,64}$'
       or char_length(v_text) not between 1 and 20
       or v_text ~ '[[:cntrl:]]'
       or char_length(v_url) > 512
       or v_url !~ '^https://([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}(/[-A-Za-z0-9._~/]*)?$'
    then
      raise exception 'invalid miniapp settings' using errcode = '22023';
    end if;

    insert into public.bale_miniapp_config(singleton, bot_username, target_url, button_text, short_name, updated_by)
      values (true, v_bot, v_url, v_text, v_short, actor)
    on conflict (singleton) do update set
      bot_username = excluded.bot_username, target_url = excluded.target_url,
      button_text = excluded.button_text, short_name = excluded.short_name,
      updated_at = now(), updated_by = actor;
  end if;
  select * into saved from public.bale_miniapp_config where singleton is true;
  return jsonb_build_object('configured', found,
    'bot_username', coalesce(saved.bot_username,''),
    'target_url', coalesce(saved.target_url,''),
    'button_text', coalesce(saved.button_text,'باز کردن اسپارک'),
    'short_name', coalesce(saved.short_name,''));
end;
$$;
revoke all on function public.bale_miniapp_settings_v1(jsonb) from public, anon;
grant execute on function public.bale_miniapp_settings_v1(jsonb) to authenticated;
notify pgrst, 'reload schema';
