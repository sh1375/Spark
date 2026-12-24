// Run from the repository root with @electric-sql/pglite in the test environment.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync as read } from 'node:fs';
import assert from 'node:assert/strict';
const db = new PGlite(),
  run = (q) => db.exec(q),
  a = '11111111-1111-4111-8111-111111111111',
  d = '22222222-2222-4222-8222-222222222222',
  p = a + '/spark-' + d + '.txt';
await run(`create role anon;create role authenticated;create role service_role bypassrls;
create schema storage;create schema auth;
create function auth.uid() returns uuid language sql as $$select '${a}'::uuid$$;
create function auth.role() returns text language sql as $$select 'service_role'$$;
create table storage.buckets(id text,public boolean,allowed_mime_types text[],file_size_limit bigint);
insert into storage.buckets values ('chat-attachments',false,null,52428800);
create table storage.objects(name text,owner_id text,bucket_id text);
alter table storage.objects enable row level security;
create table profiles(user_id uuid,is_admin boolean,is_active boolean);
insert into profiles values('${a}',true,true);
create table chat_conversations(id uuid,participant_a uuid,participant_b uuid);
insert into chat_conversations values('${d}','${a}',null);
create table channels(id uuid,type text,created_by uuid,is_locked boolean);
create table channel_members(channel_id uuid,user_id uuid,role text);
create table chat_messages(id uuid default gen_random_uuid(), sender_id uuid,file_url text,voice_url text,conversation_id uuid,file_name text,file_type text);
create table channel_messages(id uuid default gen_random_uuid(), sender_id uuid,file_url text,voice_url text,channel_id uuid,file_name text,file_type text);`);
for (const f of [
  '20261223220000_chat_attachment_admission',
  '20261223230000_chat_document_types',
  '20261224090000_attachment_controls',
  '20261224120000_clamav_no_age_limit',
])
  await run(read('supabase/migrations/' + f + '.sql', 'utf8'));
await run(`alter table profiles add is_security_admin boolean default false, add account_status text default 'ACTIVE';
  update profiles set is_security_admin=true, is_admin=false where user_id='${a}'`);
await run(read('supabase/migrations/20261224160000_attachment_readiness.sql','utf8'));
const config = (r, stop) =>
  run(`select spark_attachment_config('${a}','{"revision":${r},"enabled":true,"stopped":${stop}}','test')`);
const claim = () => run(`select spark_attachment_claim('${a}','${d}',false,'document',5,'127.0.0.1','${d}')`);
const post = () =>
  run(
    `insert into chat_messages(sender_id,file_url,conversation_id,file_name,file_size) values('${a}','${p}','${d}','note.txt',5)`,
  );
await assert.rejects(claim());
await config(1, false);
await claim();
await assert.rejects(post());
await run(`insert into chat_upload_receipts(path,actor,job,destination,scope,kind,revision,bytes,digest,mime,verdict) values('${p}','${a}','${d}','${d}','direct','document',2,5,repeat('a',64),'text/plain','{"status":"clean","sha256":"${'a'.repeat(64)}","engine":"ClamAV 1.4.7","daily":3,"main":1,"bytecode":1,"encrypted":false,"timestamp":946684800}');
insert into storage.objects values('${p}',null,'chat-attachments')`);
await post();
await assert.rejects(post());
const download = () => run(`select spark_attachment_read('${a}','${p}')`);
await download();
await config(2, true);
await assert.rejects(download());
await run('insert into chat_messages default values');
const b = '33333333-3333-4333-8333-333333333333';
await run(`insert into profiles values('${b}',false,true);
update chat_conversations set participant_b='${b}';
update spark_attachment_jobs set status='clean';
grant usage on schema storage to authenticated;
grant select,insert,update on storage.objects to authenticated;
create policy permissive_test on storage.objects for all to authenticated using(true) with check(true)`);
const change = (v, allow, actor = a) =>
  run(
    `select spark_attachment_config('${actor}','{"revision":${v},"enabled":true,"archives":true,"stopped":false,"target":"${a}","allow":${allow}}','review')`,
  );
const locked = (actor) =>
  run(
    `select spark_attachment_claim('${actor}','${d}',false,'archive',48,'127.0.0.1',gen_random_uuid(),true)`,
  );
await assert.rejects(change(3, true, b));
await change(3, false);
await assert.rejects(locked(a));
await change(4, true);
await locked(a);
await assert.rejects(locked(b));
await change(5, false);
await assert.rejects(locked(a));
await assert.rejects(change(5, true));
assert.equal((await db.query('select count(*)::int as n from spark_attachment_audit')).rows[0].n, 5);
await run(`update chat_upload_receipts set state='pending',revision=5`);
await assert.rejects(post());
await run(`set role authenticated`);
assert.equal((await db.query('select * from storage.objects')).rows.length, 0);
await assert.rejects(run("insert into storage.objects values('x',null,'chat-attachments')"));
await assert.rejects(config(6, false));
await run('reset role');
await run(
  `insert into channels values('${d}','group','${b}',false); insert into channel_members values('${d}','${a}','member');`,
);
const check = (scope, actor = a) =>
  run(`select spark_attachment_check('${actor}','${d}','${scope}','image',24,true)`);
await check('group');
await assert.rejects(check('group', b));
await run("update channels set type='channel'");
await assert.rejects(check('channel'));
await run("update channel_members set role='admin'");
await check('channel');
await run("update spark_attachment_jobs set status='clean';update spark_attachment_policy set user_rate=1");
assert.equal(
  (
    await db.query(
      `select spark_attachment_claim('${a}','${d}',false,'document',30,'127.0.0.1',gen_random_uuid())->>'error' as result`,
    )
  ).rows[0].result,
  'QUOTA',
);
await run('update spark_attachment_policy set user_rate=100,ip_rate=100');
const reserve = async (actor, job = 'gen_random_uuid()') =>
  (
    await db.query(
      `select spark_attachment_claim('${actor}','${d}',false,'document',30,'127.0.0.1',${job})->>'error' as result`,
    )
  ).rows[0].result;
assert.equal(await reserve(a, "'" + d + "'"), 'DUPLICATE');
const pressure = await Promise.all(Array.from({ length: 8 }, (_, i) => reserve(i % 2 ? a : b)));
assert.equal(pressure.filter((x) => x === null).length, 2);
assert.equal(pressure.filter((x) => x === 'BUSY').length, 6);
await run("update spark_attachment_jobs set status='expired';update spark_attachment_policy set ip_rate=1");
assert.equal(await reserve(b), 'QUOTA');
console.log('PASS attachment database controls');
await db.close();
