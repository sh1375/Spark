-- Isolated disposable PostgreSQL only. No application or user data.
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create schema private;
create schema cron;
create table public.profiles (
  user_id uuid primary key, username text, mfa_method text, is_security_admin boolean,
  is_admin boolean, is_active boolean, account_status text, updated_at timestamptz
);
create table auth.users (id uuid primary key, marker integer default 0);
create table auth.sessions (id uuid primary key, user_id uuid, aal text, not_after timestamptz);
create table auth.mfa_factors (user_id uuid, factor_type text, status text);
create table public.session_security_state (user_id uuid, revoked_at timestamptz);
create table public.security_audit_events (user_id uuid,actor_user_id uuid,target_user_id uuid,
  event_type text,event_category text,severity text,session_id uuid,result text,metadata jsonb);
create table public.notifications (user_id uuid,title text,message text,type text,read boolean);
create table public.auth_security_settings (id int);
create table public.unified_recovery_challenges (id uuid primary key,user_id uuid,claim_id uuid,used boolean default false);
create function cron.schedule(text,text,text) returns bigint language sql as 'select 1::bigint';
create function public.finalize_unified_recovery_completion_v2(cid uuid,claim uuid,success boolean)
returns jsonb language plpgsql as $$
begin
  update public.unified_recovery_challenges set used=true
   where id=cid and claim_id=claim and used is false and success;
  return jsonb_build_object('ok',found);
end
$$;
