-- Read-only projection verification, no application data.
with expected(table_name,columns) as (values
  ('contacts_email',array['id','name','email','phone','company','position','user_id','created_at']),
  ('meeting_agenda_items',array['id','meeting_id','title','presenter','duration_minutes','sort_order','description','source_decision_id']),
  ('notes',array['id','creator_id','creator_name','reminder_creator_id','reminder_creator_name','sms_include_content','title','content','drawing_data','note_type','created_at','remind_at','reminder_user_ids','reminder_sent_at','user_id','status','file_url','file_type','file_name','file_size']),
  ('spark_assistant_logs',array['id','command_text','command_type','status','result_summary','payload','error_message','created_at']),
  ('minutes_decision_updates',array['id','decision_id','minute_id','previous_status','new_status','previous_progress_percent','new_progress_percent','update_text','created_by_user_id','created_at','event_type','event_title','event_metadata','is_blocking','resolved_at','resolved_by_user_id']),
  ('notifications',array['id','title','message','type','read','created_at','user_id','sender_id','sender_name','sender_avatar_url','action_url','entity_type','entity_id','minute_id','metadata','template_event_type']),
  ('task_checklist_items',array['id','task_id','title','is_completed','sort_order']),
  ('task_attachments',array['id','task_id','file_name','file_path','file_size','mime_type','created_at']),
  ('task_workflow_steps',array['id','task_id','actor_id','action','from_user_id','to_user_id','note','created_at']),
  ('tasks',array['id','title','description','status','priority','due_date','assignee','created_at','user_id','archived','current_assignee_id','created_by_id','source_message_id']),
  ('task_workflow',array['id','task_id','actor_id','action','from_user_id','to_user_id','note','created_at']),
  ('channel_group_tasks',array['id','channel_id','title','body','status','created_by','created_at','updated_at','message_id']),
  ('chat_conversations',array['id','participant_a','participant_b','created_at','last_message_text','last_message_at','last_message_sender_id','pinned_for_a','pinned_for_b','deleted_for_a','deleted_for_b']),
  ('channels',array['id','name','description','type','is_private','created_by','last_message_at','last_message_preview','member_count','created_at']),
  ('channel_group_task_assignments',array['id','group_task_id','assignee_id','status','created_at']),
  ('channel_group_task_activities',array['id','group_task_id','user_id','note','created_at']),
  ('chat_message_reactions',array['message_id','user_id','emoji']),
  ('chat_message_stars',array['message_id']),
  ('chat_messages',array['id','body','created_at','conversation_id']),
  ('chat_reminders',array['id','message_id','user_id','remind_at','note','is_dismissed','created_at'])
)
select e.table_name,c.name as missing_column from expected e cross join lateral unnest(e.columns) c(name)
where not exists(select 1 from information_schema.columns x where x.table_schema='public' and x.table_name=e.table_name and x.column_name=c.name)
order by 1,2;
