import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { writeOnlyCredentialPatch } from '../../src/lib/writeOnlyCredentials.ts';
const read = p => readFileSync(new URL('../../'+p, import.meta.url), 'utf8');
test('remaining read paths use explicit projections', () => {
  for (const [path,table,fields] of [["src/components/SmsConfig/GroupsTab.tsx","sms_group_rules","sms_category,enabled,provider_id"],["src/components/SmsConfig/TemplatesTab.tsx","sms_templates","id,category,event_type,audience,subject,body,placeholders,is_active"],["src/components/Tasks/PersonalTaskProjects.tsx","task_personal_projects","id,owner_id,name,description,color"],["src/components/TasksPage.tsx","task_personal_projects","id,owner_id,name,description,color"],["src/components/GroupsPage.tsx","broadcast_messages","id,title,body,sender_id,scope,target_group_ids,sent_at"],["src/components/SparkConfigPanel.tsx","spark_config","id,module,enabled,trigger_keywords,description,voice_response_template,updated_at"],["src/components/SparkConfigPanel.tsx","spark_field_keywords","id,module,field_key,field_label,extract_keywords,example,sort_order"],["src/components/DailyReportConfigPanel.tsx","daily_report_config","id,is_enabled,send_time,send_days,send_via_sms,send_via_notification,send_via_bale,send_empty_report,recipient_user_ids,recipient_group_ids,notification_title_tpl,notification_body_tpl,sms_tpl,last_sent_date"],["src/components/OrgStructurePage.tsx","org_units","id,name,code,parent_id,manager_user_id,sort_order,created_at"],["src/components/OrgStructurePage.tsx","org_positions","id,unit_id,title,level,parent_position_id,sort_order,color,icon,created_at"],["src/components/OrgStructurePage.tsx","org_position_members","id,position_id,user_id,is_primary,assigned_at"],["src/components/OrgStructurePage.tsx","org_level_definitions","id,level,label,color,icon,sort_order"],["src/components/Chat/ChatActionsPanel.tsx","chat_messages","id,body,created_at,message_type,status,read_by,conversation_id,sender_id"],["src/components/Channels/ChannelActionsPanel.tsx","channel_messages","id,body,created_at,message_type,is_pinned,read_by,channel_id,sender_id"],["src/components/Channels/ChannelActionsPanel.tsx","channel_group_tasks","id,title,status"],["src/components/Channels/ChannelActionsPanel.tsx","channel_group_task_assignments","id,group_task_id,assignee_id,status"],["src/components/NotificationsConfig/LogsTab.tsx","notifications","id,user_id,title,message,type,read,created_at,sender_name,action_url,template_id,template_event_type,template_audience"]]) {
    const source=read(path);
    const pattern=new RegExp("\\.from\\('"+table+"'\\)\\s*\\.select\\('"+fields+"'"); 
    assert.match(source,pattern,path+':'+table);
  }
});
test('HR and SSO credentials are write-only, and blank existing values preserve stored credentials', () => {
  const keys=['api_key','client_secret'];
  assert.deepEqual(writeOnlyCredentialPatch(keys,{api_key:'',client_secret:''},new Set(),true),{});
  assert.deepEqual(writeOnlyCredentialPatch(keys,{api_key:'replacement',client_secret:''},new Set(),true),{api_key:'replacement'});
  const org=read('src/components/OrgStructurePage.tsx');
  assert.match(org,/writeOnlyCredentialPatch/);
  const projection=org.match(/\.from\('hr_sso_config'\)\.select\('([^']+)'\)/)?.[1];
  assert.ok(projection);
  assert.ok(!projection.split(',').includes('api_key') && !projection.split(',').includes('client_secret'));
});
test('backup requires full auth and server-side admin plus allowlisted table', () => {
  const b=read('supabase/functions/backup-data/index.ts');
  assert.match(b,/requireFullAuthAccess\(req\)/);
  assert.match(b,/profile\?\.is_admin !== true/);
  assert.match(b,/!ALLOWED_TABLES\.has\(table\)/);
  assert.match(b,/\.from\(table\)\.select\("\*"\)/);
});
