-- Read-only catalog check. Must return zero rows before deployment.
with expected(table_name,columns) as (values
  ('all_day_events',array['id','title','type','date_jy','date_jm','date_jd','user_id']),
  ('calendars',array['id','name','type','description','is_active','enable_reminder','enable_overlap','color','created_at','user_id','is_occasions','is_personal_public']),
  ('chat_messages',array['id','conversation_id','sender_id','body','message_type','status','reply_to_id','file_url','file_name','file_type','file_size','voice_url','voice_duration','is_edited','is_pinned','is_forwarded','forwarded_from_name','deleted_for_sender','deleted_for_receiver','deleted_for_all','read_by','mentioned_user_ids','created_at','updated_at']),
  ('channel_messages',array['id','channel_id','sender_id','body','message_type','reply_to_id','is_pinned','pinned_by','is_edited','deleted_for_all','read_by','mentioned_user_ids','file_url','file_name','file_type','file_size','voice_url','voice_duration','created_at','updated_at']),
  ('chat_tags',array['id','name','color','user_id']),
  ('org_organizations',array['id','name','short_name','description','logo_url','website']),
  ('task_workflow_steps',array['id','task_id','actor_id','action','from_user_id','to_user_id','note','created_at'])
)
select e.table_name,c.name as missing_column from expected e cross join lateral unnest(e.columns) c(name)
where not exists(select 1 from information_schema.columns x where x.table_schema='public' and x.table_name=e.table_name and x.column_name=c.name)
order by 1,2;
