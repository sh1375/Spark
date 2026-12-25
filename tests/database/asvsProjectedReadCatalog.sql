-- Read-only catalog verification; run after additive HR presence migration.
-- Output only schema names/columns, never rows.
do $$
begin
  if exists (
    select 1 from (values
      ('sms_group_rules',array['sms_category','enabled','provider_id']),
      ('sms_templates',array['id','category','event_type','audience','subject','body','placeholders','is_active']),
      ('task_personal_projects',array['id','owner_id','name','description','color']),
      ('broadcast_messages',array['id','title','body','sender_id','scope','target_group_ids','sent_at']),
      ('spark_config',array['id','module','enabled','trigger_keywords','description','voice_response_template','updated_at']),
      ('spark_field_keywords',array['id','module','field_key','field_label','extract_keywords','example','sort_order']),
      ('daily_report_config',array['id','is_enabled','send_time','send_days','send_via_sms','send_via_notification','send_via_bale','send_empty_report','recipient_user_ids','recipient_group_ids','notification_title_tpl','notification_body_tpl','sms_tpl','last_sent_date']),
      ('org_units',array['id','name','code','parent_id','manager_user_id','sort_order','created_at']),
      ('org_positions',array['id','unit_id','title','level','parent_position_id','sort_order','color','icon','created_at']),
      ('org_position_members',array['id','position_id','user_id','is_primary','assigned_at']),
      ('org_level_definitions',array['id','level','label','color','icon','sort_order']),
      ('chat_messages',array['id','body','created_at','message_type','status','read_by','conversation_id','sender_id']),
      ('channel_messages',array['id','body','created_at','message_type','is_pinned','read_by','channel_id','sender_id']),
      ('channel_group_tasks',array['id','title','status']),
      ('channel_group_task_assignments',array['id','group_task_id','assignee_id','status']),
      ('notifications',array['id','user_id','title','message','type','read','created_at','sender_name','action_url','template_id','template_event_type','template_audience']),
      ('sms_providers',array['id','api_url','provider_type','token','username','password','line_number','api_key']),
      ('hr_sso_config',array['id','config_type','provider_name','base_url','client_id','sync_enabled','sync_interval_minutes','last_sync_at','last_sync_status','last_sync_message','field_mappings','is_active','api_key_configured','client_secret_configured'])
    ) as expected(table_name,columns)
    cross join lateral unnest(expected.columns) as col(name)
    where not exists (
      select 1 from information_schema.columns c
      where c.table_schema='public' and c.table_name=expected.table_name and c.column_name=col.name
    )
  ) then raise exception 'Missing field in projected read catalog; inspect missing-column query'; end if;
end $$;
select 'ASVS_PROJECTED_CATALOG_PASS' as result;
