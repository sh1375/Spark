-- Run only against an empty, disposable PostgreSQL test database via psql.
\set ON_ERROR_STOP on
create schema auth;
create table auth.users(id int primary key, raw_app_meta_data jsonb);
create table auth.sessions(user_id int references auth.users);
insert into auth.users values (1,'{}'),(2,'{"spark_pending_activation":true}');
\ir ../../supabase/migrations/20261223170000_import_activation.sql
insert into auth.sessions values (1);
do $$
begin
  begin
    insert into auth.sessions values (2);
    raise exception 'Pending user was admitted';
  exception when sqlstate '28000' then null;
  end;
end;
$$;
update auth.users set raw_app_meta_data='{"spark_pending_activation":false}' where id=2;
insert into auth.sessions values (2);
