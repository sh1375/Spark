-- Run prior to both migrations; no row values are returned or changed.
\set ON_ERROR_STOP on
create temp table provider_acl_before as
select c.oid, 0::smallint as attnum, c.relacl::text as acl from pg_class c
where c.oid in ('public.sms_providers'::regclass,'public.social_channel_configs'::regclass)
union all
select a.attrelid,a.attnum,a.attacl::text from pg_attribute a
where a.attrelid in ('public.sms_providers'::regclass,'public.social_channel_configs'::regclass) and a.attnum>0 and not a.attisdropped;
create temp table provider_dml_before as
select r.role_name,b.oid,b.attnum,p.privilege,
case when b.attnum=0 then has_table_privilege(r.role_name::name,b.oid,p.privilege)
else has_column_privilege(r.role_name::name,b.oid,b.attnum,p.privilege) end as permitted
from provider_acl_before b
cross join (values ('anon'),('authenticated'),('service_role')) r(role_name)
cross join (values ('INSERT'),('UPDATE'),('REFERENCES'),('DELETE'),('TRUNCATE'),('TRIGGER')) p(privilege)
where b.attnum=0 or p.privilege in ('INSERT','UPDATE','REFERENCES');

begin;
\ir ../../supabase/migrations/20261225050200_provider_credential_presence.sql
\ir ../../supabase/migrations/20261225050300_provider_credential_read_acl.sql

do $$
begin
  if exists (select 1 from provider_dml_before b where b.permitted is distinct from
    case when b.attnum=0 then has_table_privilege(b.role_name::name,b.oid,b.privilege)
    else has_column_privilege(b.role_name::name,b.oid,b.attnum,b.privilege) end)
  then raise exception 'Provider ACL migration altered an unrelated DML privilege'; end if;
end $$;

set local role authenticated;
do $$
begin
  perform id,title,api_key_configured,username_configured,password_configured,token_configured from public.sms_providers limit 0;
  perform id,channel,bot_token_configured,webhook_secret_configured,redis_url_configured,ext_supabase_service_key_configured from public.social_channel_configs limit 0;
  begin
    perform api_key,username,password,token from public.sms_providers limit 0;
    raise exception 'authenticated unexpectedly read SMS credentials';
  exception when insufficient_privilege then null;
  end;
  begin
    perform bot_token,webhook_secret,redis_url,ext_supabase_service_key from public.social_channel_configs limit 0;
    raise exception 'authenticated unexpectedly read Social credentials';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set local role anon;
do $$
begin
  begin
    perform api_key,username,password,token from public.sms_providers limit 0;
    raise exception 'anon unexpectedly read SMS credentials';
  exception when insufficient_privilege then null;
  end;
  begin
    perform bot_token,webhook_secret,redis_url,ext_supabase_service_key from public.social_channel_configs limit 0;
    raise exception 'anon unexpectedly read Social credentials';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

set local role service_role;
do $$
begin
  perform api_key,username,password,token,api_key_configured from public.sms_providers limit 0;
  perform bot_token,webhook_secret,redis_url,ext_supabase_service_key,bot_token_configured from public.social_channel_configs limit 0;
end $$;
reset role;
rollback;

do $$
begin
  if exists (select 1 from provider_acl_before b
    left join pg_class c on b.attnum=0 and c.oid=b.oid
    left join pg_attribute a on b.attnum>0 and a.attrelid=b.oid and a.attnum=b.attnum
    where (case when b.attnum=0 then c.relacl::text else a.attacl::text end) is distinct from b.acl)
  or (select count(*) from pg_attribute a where a.attrelid in ('public.sms_providers'::regclass,'public.social_channel_configs'::regclass) and a.attnum>0 and not a.attisdropped)
    <> (select count(*) from provider_acl_before where attnum>0)
  then raise exception 'Provider ACL/schema rollback failed'; end if;
end $$;
select 'PROVIDER_CREDENTIAL_ACL_ROLLBACK_PASS' as result;
