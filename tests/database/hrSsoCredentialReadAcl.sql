-- Run prior to both migrations; no row values are returned or changed.
\set ON_ERROR_STOP on
create temp table hr_acl_before as
select c.oid, 0::smallint as attnum, c.relacl::text as acl from pg_class c
where c.oid in ('public.hr_sso_config'::regclass)
union all
select a.attrelid,a.attnum,a.attacl::text from pg_attribute a
where a.attrelid in ('public.hr_sso_config'::regclass) and a.attnum>0 and not a.attisdropped;
create temp table hr_dml_before as
select r.role_name,b.oid,b.attnum,p.privilege,
case when b.attnum=0 then has_table_privilege(r.role_name::name,b.oid,p.privilege)
else has_column_privilege(r.role_name::name,b.oid,b.attnum,p.privilege) end as permitted
from hr_acl_before b
cross join (values ('anon'),('authenticated'),('service_role')) r(role_name)
cross join (values ('INSERT'),('UPDATE'),('REFERENCES'),('DELETE'),('TRUNCATE'),('TRIGGER')) p(privilege)
where b.attnum=0 or p.privilege in ('INSERT','UPDATE','REFERENCES');

begin;
\ir ../../supabase/migrations/20261225090000_hr_sso_credential_presence.sql
\ir ../../supabase/migrations/20261225090100_hr_sso_credential_read_acl.sql

do $$
begin
  if exists (select 1 from hr_dml_before b where b.permitted is distinct from
    case when b.attnum=0 then has_table_privilege(b.role_name::name,b.oid,b.privilege)
    else has_column_privilege(b.role_name::name,b.oid,b.attnum,b.privilege) end)
  then raise exception 'Provider ACL migration altered an unrelated DML privilege'; end if;
end $$;

set local role authenticated;
do $$ begin
  perform id,config_type,api_key_configured,client_secret_configured from public.hr_sso_config limit 0;
  begin
    perform api_key,client_secret from public.hr_sso_config limit 0;
    raise exception 'authenticated unexpectedly read HR credentials';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set local role anon;
do $$ begin
  begin
    perform api_key,client_secret from public.hr_sso_config limit 0;
    raise exception 'anon unexpectedly read HR credentials';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;
set local role service_role;
do $$ begin
  perform api_key,client_secret,api_key_configured from public.hr_sso_config limit 0;
end $$;
reset role;
rollback;

do $$
begin
  if exists (select 1 from hr_acl_before b
    left join pg_class c on b.attnum=0 and c.oid=b.oid
    left join pg_attribute a on b.attnum>0 and a.attrelid=b.oid and a.attnum=b.attnum
    where (case when b.attnum=0 then c.relacl::text else a.attacl::text end) is distinct from b.acl)
  or (select count(*) from pg_attribute a where a.attrelid in ('public.hr_sso_config'::regclass) and a.attnum>0 and not a.attisdropped)
    <> (select count(*) from hr_acl_before where attnum>0)
  then raise exception 'Provider ACL/schema rollback failed'; end if;
end $$;
select 'HR_SSO_CREDENTIAL_ACL_ROLLBACK_PASS' as result;
