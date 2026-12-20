-- Run as database operator. No personal identifiers, credentials or message contents.
begin transaction read only;
select to_regprocedure('public.visible_decision_units_v1(uuid)') is not null as unit_labels_installed,
       to_regclass('private.decision_reader_units') is not null as unit_links_installed,
       position('lookupReason' in coalesce(pg_get_functiondef(to_regprocedure('public.meeting_sms_receipts_v1(uuid)')),''))>0 as receipts_updated;
select status,count(*) from public.bulk_classify_phone_sync(true) group by status;
select m.status, count(distinct d.id) decisions,
 count(distinct d.id) filter(where l.unit_id is not null) with_links,
 count(distinct d.id) filter(where u.name like '%فناوری اطلاعات%') linked_to_it
 from public.minutes m join public.minutes_decisions d on d.minute_id=m.id
 left join private.decision_reader_units l on l.decision_id=d.id
 left join public.org_units u on u.id=l.unit_id
 where m.meeting_title_snapshot like '%تست%' or d.title like '%تست%'
 group by m.status;
select sp.provider_type,sp.is_active,l.status,l.delivery_status,
 count(*) attempts,count(nullif(trim(l.provider_message_id::text),'')) with_tracking_id,
 count(l.delivery_checked_at) checked
 from public.sms_dispatch_logs l join public.meetings m on m.id=l.meeting_id
 left join public.sms_providers sp on sp.id=l.provider_id
 where m.subject like '%تست پیامک%' and l.category='meeting'
 group by sp.provider_type,sp.is_active,l.status,l.delivery_status;
rollback;
