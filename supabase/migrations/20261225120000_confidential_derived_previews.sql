-- Preserve existing trigger functions, owners, OIDs, ACLs and Unicode
-- fallback text. Modify only the single NEW.body occurrence in each verified
-- trigger function; abort on schema drift instead of inventing a replacement.
do $$
declare
  f text;
  original_definition text;
  patched_definition text;
  original_oid oid;
  before_owner oid;
  before_acl aclitem[];
  before_configuration text[];
  before_security boolean;
  matches integer;
begin
  perform set_config('lock_timeout','5s',true);
  foreach f in array array['ch_update_channel_last_message','update_channel_last_message','update_conversation_last_message'] loop
    original_oid := to_regprocedure('public.'||f||'()');
    if original_oid is null then raise exception 'Missing preview trigger function: %',f; end if;
    select pg_get_functiondef(p.oid),p.proowner,p.proacl,p.proconfig,p.prosecdef
      into original_definition,before_owner,before_acl,before_configuration,before_security
      from pg_proc p where p.oid=original_oid and p.prorettype='trigger'::regtype;
    if original_definition is null or not before_security then
      raise exception 'Unexpected preview trigger signature/security: %',f;
    end if;
    select count(*) into matches from regexp_matches(original_definition,'NEW\.body','gi');
    if matches <> 1 then raise exception 'Unexpected preview body references: %',f; end if;
    patched_definition := regexp_replace(original_definition,'NEW\.body',
      '(CASE WHEN NEW.message_type::text = ''confidential'' THEN ''پیام محرمانه'' ELSE NEW.body END)','i');
    execute patched_definition;
    if not exists(select 1 from pg_proc p where p.oid=original_oid and p.proowner=before_owner
      and p.proacl is not distinct from before_acl and p.proconfig is not distinct from before_configuration
      and p.prosecdef=before_security) then
      raise exception 'Unexpected preview trigger metadata change: %',f;
    end if;
  end loop;
end
$$;

-- Reclassification of a previously ordinary latest message must also suppress
-- its cached preview. Never advance timestamps or mutate the actual message.
create function public.spark_guard_chat_confidential_preview_v1()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if NEW.message_type::text='confidential' then
    update public.chat_conversations c
       set last_message_text='پیام محرمانه'
     where c.id=NEW.conversation_id and c.last_message_at=NEW.created_at
       and c.last_message_sender_id is not distinct from NEW.sender_id
       and c.last_message_text is distinct from 'پیام محرمانه';
  end if;
  return NEW;
end
$$;
create function public.spark_guard_channel_confidential_preview_v1()
returns trigger language plpgsql security definer set search_path=''
as $$
begin
  if NEW.message_type::text='confidential' then
    update public.channels c
       set last_message_preview='پیام محرمانه'
     where c.id=NEW.channel_id and c.last_message_at=NEW.created_at
       and c.last_message_preview is distinct from 'پیام محرمانه';
  end if;
  return NEW;
end
$$;
revoke all on function public.spark_guard_chat_confidential_preview_v1(),public.spark_guard_channel_confidential_preview_v1() from PUBLIC,anon,authenticated;
create trigger spark_chat_confidential_preview_update
after update of message_type,body on public.chat_messages
for each row when (NEW.message_type::text='confidential')
execute function public.spark_guard_chat_confidential_preview_v1();
create trigger spark_channel_confidential_preview_update
after update of message_type,body on public.channel_messages
for each row when (NEW.message_type::text='confidential')
execute function public.spark_guard_channel_confidential_preview_v1();

-- Exact cached timestamp + sender (where available) ties the redaction to the
-- current denormalized preview. Same-timestamp ties are masked conservatively.
update public.chat_conversations c
   set last_message_text='پیام محرمانه'
 where c.last_message_text is distinct from 'پیام محرمانه'
   and exists(select 1 from public.chat_messages m
     where m.conversation_id=c.id and m.created_at=c.last_message_at
       and m.sender_id is not distinct from c.last_message_sender_id
       and m.message_type::text='confidential');
update public.channels c
   set last_message_preview='پیام محرمانه'
 where c.last_message_preview is distinct from 'پیام محرمانه'
   and exists(select 1 from public.channel_messages m
     where m.channel_id=c.id and m.created_at=c.last_message_at
       and m.message_type::text='confidential');
notify pgrst, 'reload schema';
