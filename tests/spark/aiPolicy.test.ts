import test from 'node:test';
import assert from 'node:assert/strict';
import { endpoint, validate } from '../../supabase/functions/spark-ai/policy.ts';
import { isKnownSparkPath } from '../../src/app/navigation/rootPath.ts';

test('health page is a public root route, no wildcard children', () => {
  assert.ok(isKnownSparkPath('/healthcheck/'));
  assert.equal(isKnownSparkPath('/healthcheck/admin'), false);
});
test('offline endpoints use a fixed HTTPS chat route on explicitly allowed private addresses only', () => {
  for (const suffix of ['', '/v1', '/v1/', '/v1/chat/completions']) {
    assert.equal(
      endpoint('offline', 'https://192.168.10.8:1235' + suffix, 'https://192.168.10.8:1235'),
      'https://192.168.10.8:1235/v1/chat/completions',
    );
  }
  for (const v of [
    'https://example.com',
    'http://192.168.10.8:1235',
    'https://192.168.10.9:1235',
    'https://192.168.10.8:1236',
    'https://192.168.10.8:1235/admin',
    'https://192.168.10.8:1235/?x=1',
    'http://127.0.0.1',
    'http://172.32.0.1',
    'http://169.254.169.254',
    'http://10.0.0.1.example.org',
    'http://10.2.3.4/admin',
    'http://user@10.0.0.1',
    'http://192.168.0.1/?x=1',
  ]) {
    assert.throws(() => endpoint('offline', v, 'https://192.168.10.8:1235'));
  }
});
test('per-user limits cannot override global settings or accept invalid numbers', () => {
  const limits = { daily: 10000, monthly: 20000, requests: 20, rpm: 10, blocked: false };
  assert.deepEqual(validate({ ...limits, server_daily: 1, endpoint: 'ignored' }, true), limits);
  for (const rpm of [0, 1.5, NaN, '12']) assert.throws(() => validate({ ...limits, rpm }, true));
});
test('health checks return 503 on a broken dependency and never disclose its body', async () => {
  const oldFetch = globalThis.fetch;
  let handler: (request: Request) => Promise<Response>;
  Object.assign(globalThis, {
    Deno: {
      env: { get: () => 'https://test.invalid' },
      serve: (fn: typeof handler) => {
        handler = fn;
      },
    },
  });
  globalThis.fetch = async (url) =>
    String(url).endsWith('/status') ? new Response('private diagnostic', { status: 500 }) : Response.json(true);
  try {
    await import('../../supabase/functions/spark-health/index.ts');
    const res = await handler!(new Request('https://test.invalid'));
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.equal(body.checks.storage.ok, false);
    assert.equal(body.checks.database.ok, true);
    assert.ok(!JSON.stringify(body).includes('private diagnostic'));
  } finally {
    globalThis.fetch = oldFetch;
    Reflect.deleteProperty(globalThis, 'Deno');
  }
});


import { modelPlainAnswer, projectModelCommand } from '../../supabase/functions/spark-ai/modelCommand.ts';

test('model action responses are projected by command, never extended using untrusted fields', () => {
  const command = projectModelCommand(JSON.parse('{"type":"chat_send_message","targetUser":"علی","messageBody":"سلام\\nخوبی؟","messageImportance":"urgent","confidence":0.95,"autoExecute":true,"requiresConfirmation":false,"page":"portal-config","__proto__":{"unsafe":1},"user_id":"forged"}'));
  assert.deepEqual(command, {
    type: 'chat_send_message', targetUser: 'علی', messageBody: 'سلام\nخوبی؟',
    messageImportance: 'urgent', confidence: 0.95, autoExecute: false,
  });
  assert.equal(projectModelCommand({type:'navigate', page:'calendar', confidence:0.9, autoExecute:true}).autoExecute, true);
  assert.equal(projectModelCommand({type:'navigate', page:'calendar', confidence:0.5, autoExecute:true}).autoExecute, false);
});
test('malformed provider data cannot reach the action executor as a valid command', () => {
  const base = { confidence: 0.9, autoExecute: true };
  for (const command of [
    {...base,type:'toString'},
    {...base,type:'navigate',page:'https://example.invalid'},
    {...base,type:'chat_send_message',targetUser:{name:'a'},messageBody:'hello'},
    {...base,type:'chat_send_message',targetUser:'a',messageBody:'x'.repeat(16385)},
    {...base,type:'chat_send_message',targetUser:'a\nb',messageBody:'hello'},
    {...base,type:'chat_send_message',targetUser:'a'},
    {...base,type:'cancel_meeting',meetingSubjectQuery:''},
    {...base,type:'reschedule_meeting',meetingSubjectQuery:'a',timeDeltaMinutes:1440},
    {...base,type:'reschedule_meeting',meetingSubjectQuery:'a',timeDeltaMinutes:1.5},
    {...base,type:'calendar_navigate_date',calendarDate:'1405/07/31'},
    {...base,type:'meeting_request',startTime:'25:00'},
    {...base,type:'meeting_request',participantNames:Array(101).fill('a')},
    {...base,type:'create_task',taskTitle:'a',priority:'bad'},
    {...base,type:'create_note',noteTitle:'',noteContent:''},
    {...base,type:'query_meetings_count',confidence:Infinity},
    {...base,type:'query_meetings_count',confidence:'0.9'},
    {...base,type:'query_meetings_count',confidence:1.1},
  ]) {
    const result = projectModelCommand(command);
    assert.equal(result.type,'unknown', JSON.stringify(command).slice(0,200));
    assert.equal(result.autoExecute,false);
  }
  assert.equal(modelPlainAnswer('پاسخ متنی').type,'conversational');
  assert.equal(modelPlainAnswer('x'.repeat(65537)).type,'unknown');
});
test('valid Persian calendar and meeting commands keep compatible optional fields', () => {
  assert.deepEqual(projectModelCommand({
    type:'meeting_request', confidence:0.9, autoExecute:true,
    subject:'جلسه', date:'۱۴۰۵/۹/۲', startTime:'۰۹:۰۰', endTime:'10:00',
    participantNames:['علی','علی','رضا'], priority:'medium', phone:'',
  }), {
    type:'meeting_request', confidence:0.9, autoExecute:false,
    subject:'جلسه', date:'1405/09/02', startTime:'09:00', endTime:'10:00',
    participantNames:['علی','رضا'], priority:'medium',
  });
});
