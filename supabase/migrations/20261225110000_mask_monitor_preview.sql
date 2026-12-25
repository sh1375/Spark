-- Restrictive policies intersect, never expand, all existing row policies.
-- Monitoring permission alone must not grant confidential content.
create policy spark_chat_confidential_participant_only on public.chat_messages
as restrictive for select to authenticated
using (message_type::text is distinct from 'confidential' or private.is_chat_participant(conversation_id));
create policy spark_channel_confidential_member_only on public.channel_messages
as restrictive for select to authenticated
using (message_type::text is distinct from 'confidential' or private.is_channel_member_of(channel_id));

-- Monitoring preview APIs do not elevate access: callers retain all table RLS.
-- Confidential bodies are never returned, even to a participant.
create function public.spark_monitor_chat_preview_v1(p_conversation_id uuid)
returns table(id uuid, conversation_id uuid, sender_id uuid, body text, message_type text, created_at timestamptz)
language sql stable security invoker set search_path=''
as $$
  select m.id,m.conversation_id,m.sender_id,
    case when m.message_type::text='confidential' then null::text else m.body end,
    m.message_type::text,m.created_at
  from public.chat_messages m
  where private.is_current_session_fully_authorized() and m.conversation_id=p_conversation_id
  order by m.created_at desc,m.id desc limit 5
$$;
create function public.spark_monitor_channel_preview_v1(p_channel_id uuid)
returns table(id uuid, channel_id uuid, sender_id uuid, body text, message_type text, created_at timestamptz)
language sql stable security invoker set search_path=''
as $$
  select m.id,m.channel_id,m.sender_id,
    case when m.message_type::text='confidential' then null::text else m.body end,
    m.message_type::text,m.created_at
  from public.channel_messages m
  where private.is_current_session_fully_authorized() and m.channel_id=p_channel_id
  order by m.created_at desc,m.id desc limit 5
$$;
revoke all on function public.spark_monitor_chat_preview_v1(uuid), public.spark_monitor_channel_preview_v1(uuid) from PUBLIC,anon;
grant execute on function public.spark_monitor_chat_preview_v1(uuid), public.spark_monitor_channel_preview_v1(uuid) to authenticated;
notify pgrst, 'reload schema';
