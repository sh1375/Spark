-- Disposable contract fixture: deployed legacy functions are represented
-- by their existing API and state changes; actual notifications are not sent.
create role anon;
create role authenticated;
create schema auth;
create schema private;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('spark.fixture_actor',true),'')::uuid
$$;
create function private.is_current_session_fully_authorized() returns boolean language sql stable as $$
  select coalesce(current_setting('spark.fixture_full',true)='true',false)
$$;
create function private.current_user_has_permission_v1(p_key text) returns boolean language sql stable as $$
  select p_key='minutes_approve' and current_setting('spark.fixture_approval_permission',true)='true'
$$;
create table public.profiles(user_id uuid primary key,full_name text);
create table public.minutes(
  id uuid primary key,revision_number int not null,official_number text,
  meeting_title_snapshot text,meeting_date_snapshot date,secretary_name_snapshot text,
  approval_mode text,status text,submitted_at timestamptz,updated_at timestamptz not null,
  created_by_user_id uuid,secretary_user_id uuid,chair_user_id uuid,
  secretary_confirmed_at timestamptz,chair_confirmed_at timestamptz,published_at timestamptz
);
create table public.minutes_approvals(
 id uuid primary key,minute_id uuid,revision_number int,status text,approver_user_id uuid,delegate_user_id uuid
);
create table public.minutes_audit_log(
 id bigint generated always as identity primary key,minute_id uuid,actor_user_id uuid,action text,
 entity_type text,entity_id uuid,revision_number int,created_at timestamptz default clock_timestamp()
);
create function public.confirm_minutes_by_secretary(p_minute_id uuid,p_expected_updated_at timestamptz)
returns jsonb language plpgsql as $$
declare m public.minutes;
begin
 update public.minutes set secretary_confirmed_at=clock_timestamp(),updated_at=clock_timestamp()
 where id=p_minute_id and secretary_user_id=auth.uid() and updated_at=p_expected_updated_at
 returning * into m;
 if not found then return '{"success":false}'; end if;
 insert into public.minutes_audit_log(minute_id,actor_user_id,action,entity_type,entity_id,revision_number)
 values(m.id,auth.uid(),'secretary_confirmed','minute',m.id,m.revision_number);
 return '{"success":true}';
end
$$;
create function public.confirm_and_publish_minutes_by_chair(p_minute_id uuid,p_expected_updated_at timestamptz)
returns jsonb language plpgsql as $$
declare m public.minutes;
begin
 update public.minutes set chair_confirmed_at=clock_timestamp(),published_at=clock_timestamp(),
   updated_at=clock_timestamp(),status='published'
 where id=p_minute_id and chair_user_id=auth.uid() and updated_at=p_expected_updated_at
   and secretary_confirmed_at is not null returning * into m;
 if not found then return '{"success":false}'; end if;
 insert into public.minutes_audit_log(minute_id,actor_user_id,action,entity_type,entity_id,revision_number)
 values(m.id,auth.uid(),'chair_confirmed','minute',m.id,m.revision_number),
   (m.id,auth.uid(),'minute_published','minute',m.id,m.revision_number);
 return '{"success":true}';
end
$$;
