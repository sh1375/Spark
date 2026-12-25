-- Phase 2: apply only after compatible frontend and restore changes are live.
-- Preserve role-specific prior metadata access. Remove browser SELECT of the
-- explicit secret columns; no other table, DML, role membership or RLS changes.
do $$
declare
  r record;
  target oid;
  role_name text;
  allowed text;
  all_cols text;
  anon_cols text;
  authenticated_cols text;
  col record;
begin
  perform set_config('lock_timeout', '5s', true);
  for r in select * from (values
    ('public.sms_providers', array['api_key','username','password','token'], array['id','title','provider_name','provider_type','is_public_gateway','api_url','line_number','sender_number','is_active','is_default','created_at','updated_at','api_key_configured','username_configured','password_configured','token_configured']),
    ('public.social_channel_configs', array['bot_token','webhook_secret','redis_url','ext_supabase_service_key'], array['id','channel','bot_username','default_chat_id','is_active','webhook_url','notes','created_at','updated_at','ext_supabase_url','bot_token_configured','webhook_secret_configured','redis_url_configured','ext_supabase_service_key_configured'])
  ) as scope(table_name, forbidden_columns, allowed_columns) loop
    target := to_regclass(r.table_name);
    if target is null then raise exception 'Missing settings table %', r.table_name; end if;
    if not has_table_privilege('service_role',target,'SELECT') then
      raise exception 'service_role read missing before ACL change on %', r.table_name;
    end if;
    if exists (select 1 from unnest(r.allowed_columns || r.forbidden_columns) as n(name)
      where not exists (select 1 from pg_attribute a where a.attrelid=target and a.attname::text=n.name and a.attnum>0 and not a.attisdropped)) then
      raise exception 'Unexpected settings schema on %', r.table_name;
    end if;
    -- Snapshot effective metadata privileges before any browser revocation.
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into anon_cols
      from pg_attribute a where a.attrelid=target and a.attnum>0 and not a.attisdropped
        and a.attname::text=any(r.allowed_columns) and has_column_privilege('anon',target,a.attnum,'SELECT');
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into authenticated_cols
      from pg_attribute a where a.attrelid=target and a.attnum>0 and not a.attisdropped
        and a.attname::text=any(r.allowed_columns) and has_column_privilege('authenticated',target,a.attnum,'SELECT');
    select string_agg(quote_ident(attname), ', ' order by attnum) into all_cols
      from pg_attribute where attrelid=target and attnum>0 and not attisdropped;

    execute format('revoke select on table %s from public, anon, authenticated', target::regclass);
    execute format('revoke select (%s) on table %s from public, anon, authenticated', all_cols, target::regclass);
    if anon_cols is not null then execute format('grant select (%s) on table %s to anon',anon_cols,target::regclass); end if;
    if authenticated_cols is not null then execute format('grant select (%s) on table %s to authenticated',authenticated_cols,target::regclass); end if;

    -- A role inherited through some other ACL may still hold full SELECT; fail
    -- atomically rather than changing membership or broadening the revoke.
    if has_table_privilege('anon',target,'SELECT') or has_table_privilege('authenticated',target,'SELECT')
      or not has_table_privilege('service_role',target,'SELECT') then
      raise exception 'Provider table privilege verification failed on %',r.table_name;
    end if;
    for col in select a.attname,a.attnum from pg_attribute a where a.attrelid=target and a.attnum>0 and not a.attisdropped loop
      if not has_column_privilege('service_role',target,col.attnum,'SELECT') then
        raise exception 'Backend service lost read privilege on %',r.table_name;
      end if;
      if not (col.attname::text=any(r.allowed_columns)) and (
        has_column_privilege('anon',target,col.attnum,'SELECT') or has_column_privilege('authenticated',target,col.attnum,'SELECT')) then
        raise exception 'Unexpected browser read privilege on %',r.table_name;
      end if;
    end loop;
    -- Validate every previously accessible metadata field remains accessible.
    foreach role_name in array array['anon','authenticated'] loop
      allowed := case when role_name='anon' then anon_cols else authenticated_cols end;
      if allowed is not null then
        for col in select a.attname,a.attnum from pg_attribute a where a.attrelid=target and a.attnum>0 and not a.attisdropped loop
          if quote_ident(col.attname)=any(string_to_array(allowed,', '))
            and not has_column_privilege(role_name::name,target,col.attnum,'SELECT') then
            raise exception 'Metadata read privilege lost on %',r.table_name;
          end if;
        end loop;
      end if;
    end loop;
  end loop;
end
$$;
notify pgrst, 'reload schema';
