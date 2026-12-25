-- Read-only current catalog verification: must return zero missing columns.
with expected(table_name,columns) as (values
  ('meetings',array['id']),
  ('contacts_email',array['id','name','email','phone','company','position','user_id','created_at']),
  ('channel_group_tasks',array['id']),
  ('broadcast_messages',array['id']),
  ('chat_tags',array['id','name','color','user_id']),
  ('chat_messages',array['id']),
  ('daily_report_config',array['id']),
  ('notes',array['id','creator_id','creator_name','reminder_creator_id','reminder_creator_name','sms_include_content','title','content','drawing_data','note_type','created_at','remind_at','reminder_user_ids','reminder_sent_at','user_id','status','file_url','file_type','file_name','file_size']),
  ('spark_assistant_logs',array['id','command_text','command_type','status','result_summary','payload','error_message','created_at']),
  ('tasks',array['id','title','description','status','priority','due_date','assignee','archived','created_at','user_id','source_message_id','current_assignee_id','created_by_id','start_date','personal_project_id','project_id','progress_percent','estimated_minutes','tags','actual_minutes','parent_task_id','reminder_at'])
)
select e.table_name,c.name as missing_column from expected e cross join lateral unnest(e.columns) c(name)
where not exists(select 1 from information_schema.columns x where x.table_schema='public' and x.table_name=e.table_name and x.column_name=c.name)
order by 1,2;
