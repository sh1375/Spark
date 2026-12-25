-- Read-only deployment check, never selects credentials or application records.
DO $$
DECLARE missing text;
BEGIN
  WITH projection(t, fields) AS (VALUES
      ('calendar_occasions','id,title,calendar_type,month,day,is_holiday,is_celebration,is_active,created_at'),
      ('chat_tags','id,name,color,user_id'),
      ('call_sessions','id,caller_id,callee_id,call_type,status,created_at,duration_seconds'),
      ('contacts_email','id,name,email,phone,company,position,user_id,created_at'),
      ('system_config','id,section,key,value,value_type,label,description'),
      ('minutes_participants','id'),
      ('minutes_external_participants','id'),
      ('minutes_agenda_results','id'),
      ('notification_group_rules','notification_type,enabled'),
      ('notification_templates','id,category,event_type,audience,title,body,icon,color,placeholders,is_active'),
      ('profiles','id,user_id,full_name,email,username,phone,organization,position,location,bio,avatar_url,national_id,birth_date,gender,city,department,employee_id,hire_date,bale_chat_id,primary_position_id,primary_unit_id,created_at,updated_at'),
      ('meetings','request_local_date,location,representative,duration,status,priority,status_type,request_date,subject,phone'),
      ('participants','id'),
      ('tasks','created_at,status'),
      ('sms_dispatch_logs','id,created_at,target_user_id,target_phone,category,event_type,message,provider_id,provider_name,status,error_text,pack_id,cost,provider_message_id,delivery_status,delivery_code,delivery_checked_at'),
      ('sms_providers','id,title,provider_type,is_default,line_number'),
      ('user_groups','id,name,display_name,description,is_system,is_public,permissions'),
      ('audit_log','id,action,created_at,module,severity,ip_address,details,user_agent'),
      ('user_access_relations','id,user_id,related_user_id,relation_type,note,created_at'),
      ('meeting_agenda_items','id,source_decision_id,title,presenter,duration_minutes,sort_order,description'),
      ('user_preferences','default_calendar_view,default_landing_page,reminder_minutes,show_past_meetings,show_cancelled_meetings,compact_cards,notifications_enabled,theme,accent_color,hide_offhours,work_start_time,work_end_time'),
      ('daily_report_config','id,is_enabled,send_time,send_days,send_empty_report,send_via_notification,send_via_sms,send_via_bale,notification_title_tpl,notification_body_tpl,sms_tpl,recipient_user_ids,recipient_group_ids')
  ), expected AS (SELECT t, unnest(string_to_array(fields,',')) AS c FROM projection)
  SELECT string_agg(t||'.'||c, ', ' ORDER BY t,c) INTO missing
  FROM expected WHERE NOT EXISTS (SELECT 1 FROM information_schema.columns x WHERE x.table_schema='public' AND x.table_name=expected.t AND x.column_name=expected.c);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Missing projection columns: %', missing; END IF;
END $$;
SELECT 'PROJECTION_CATALOG_PASS';
