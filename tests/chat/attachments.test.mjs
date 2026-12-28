import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync, crc32 } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { transform } from 'esbuild';
import vm from 'node:vm';
import {
  approved,
  accept,
  canonical,
  documents,
  metadata,
  contentMatches,
  messages,
  MAX_ATTACHMENT,
} from '../../supabase/functions/_shared/chatPolicy.ts';
import { persistAttachment, uploadFailure } from '../../src/lib/chatUpload.ts';
import { chatAttachmentQuery } from '../../supabase/functions/_shared/operationQuery.ts';
import { withCors } from '../../supabase/functions/_shared/cors.ts';

function chunk(name, data) {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length);
  b.write(name, 4);
  data.copy(b, 8);
  b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4);
  return b;
}
function png(size) {
  const header = Buffer.from('89504e470d0a1a0a', 'hex');
  const ihdr = chunk('IHDR', Buffer.from('00000001000000010802000000', 'hex'));
  const data = chunk('IDAT', deflateSync(Buffer.from([0, 10, 20, 30])));
  const end = chunk('IEND', Buffer.alloc(0));
  const pad = size
    ? chunk('paDd', Buffer.alloc(size - 8 - ihdr.length - data.length - end.length - 12))
    : Buffer.alloc(0);
  return Buffer.concat([header, ihdr, pad, data, end]);
}
const file = new Blob([png()], { type: 'image/png' });
test('extension, declared MIME and structure must agree', () => {
  assert.equal(metadata('bad.exe.png', 'image/png', 50), 'TYPE');
  assert.equal(metadata('bad.js', 'image/png', 50), 'TYPE');
  assert.equal(metadata('bad.png', 'image/gif', 50), 'TYPE');
  assert.equal(metadata('bad.png', 'image/png', MAX_ATTACHMENT + 1), 'SIZE');
  assert.equal(metadata('bad.png', 'image/png', 0), 'SIZE');
  assert.ok(!contentMatches(Buffer.from('MZ synthetic'), 'image/png'));
  const corrupt = png();
  corrupt[45] ^= 1;
  assert.ok(!contentMatches(corrupt, 'image/png'));
  assert.ok(!contentMatches(png().subarray(0, -1), 'image/png'));
});
test('optional voice and document types require explicit approval', () => {
  const wav = Buffer.from(
    '524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000',
    'hex',
  );
  for (const [name, type, data] of [
    ['voice.wav', 'audio/wav', wav],
    ['note.txt', 'text/plain', Buffer.from('گزارش')],
  ]) {
    assert.equal(metadata(name, type, data.length), type === 'text/plain' ? null : 'TYPE');
    assert.equal(metadata(name, type, data.length, [type]), null);
    assert.ok(contentMatches(data, type));
    assert.ok(!contentMatches(Buffer.from([77, 90, 0]), type));
  }
});
for (const scope of [null, 'room']) {
  test('commit, denial and disconnect ' + String(scope), async () => {
    for (const mode of ['ok', 'denied', 'offline', 'cleanup-error']) {
      const objects = new Set();
      const invoke = async (route, body) => {
        if (route.includes('cancel')) {
          if (mode === 'cleanup-error') throw Error('private');
          objects.delete(body.path);
          return { data: {}, error: null };
        }
        objects.add('ours');
        return { data: { path: 'ours' }, error: null };
      };
      const result = await persistAttachment(invoke, file, 'test.png', scope, async () => {
        if (mode === 'offline') throw new TypeError('private');
        return { error: mode === 'ok' ? null : { code: '42501', message: 'private' } };
      });
      assert.equal(
        result,
        {
          ok: null,
          denied: messages.ACCESS,
          offline: messages.NETWORK,
          'cleanup-error': messages.CLEANUP,
        }[mode],
      );
      assert.equal(objects.size, Number(mode === 'ok' || mode === 'cleanup-error'));
    }
  });
}
test('errors never echo upstream diagnostics', async () => {
  for (const [status, code] of [
    [413, 'SIZE'],
    [403, 'ACCESS'],
    [415, 'TYPE'],
    [500, 'STORAGE'],
  ]) {
    assert.equal(await uploadFailure({ context: new Response('private', { status }) }), code);
  }
  assert.equal(
    await persistAttachment(
      async () => {
        throw new TypeError('private');
      },
      file,
      'a.png',
      null,
      () => assert.fail(),
    ),
    messages.NETWORK,
  );
});
const source = readFileSync('supabase/functions/chat-attachment-upload/index.ts', 'utf8').replace(
  /^import .*$/gm,
  '',
);
const { code } = await transform(source, { loader: 'ts' });
function edge(authorized = true, verdict = 'clean', policyError = null) {
  let handler,
    writes = 0;
  const receipts = {
    select() {
      return this;
    },
    neq() {
      return this;
    },
    lt() {
      return this;
    },
    order() {
      return this;
    },
    limit() {
      return { data: [] };
    },
    insert() {
      return { error: null };
    },
  };
  const userClient = {
    storage: {
      from() {
        return {
          upload: async (path, body) => {
            writes++;
            return { error: null };
          },
        };
      },
    },
  };
  vm.runInNewContext(code, {
    chatAttachmentQuery,
    URL,
    Response,
    Uint8Array,
    crypto,
    performance,
    documents,
    setTimeout,
    clearTimeout,
    scanDocument: async () => (verdict === 'clean' ? { status: 'clean', sha256: 'a'.repeat(64) } : verdict),
    metadata,
    contentMatches,
    withCors,
    Deno: { serve: (fn) => (handler = fn), env: { get: () => '' } },
    createClient: () => ({
      storage: userClient.storage,
      rpc: async () => ({ data: { scope: 'direct', revision: 1 }, error: policyError }),
      from: (name) =>
        name === 'spark_attachment_jobs'
          ? {
              update() {
                return this;
              },
              eq() {
                return this;
              },
            }
          : receipts,
    }),
    requireFullAuthAccess: async () => ({ ok: authorized, userId: 'fixture', userClient }),
  });
  return {
    send: (body, size = body.length, ext = 'png', mime = 'image/png') =>
      handler(
        new Request(
          'https://edge.invalid/upload?conversation=11111111-1111-4111-8111-111111111111&request=22222222-2222-4222-8222-222222222222&ext=' +
            ext +
            '&size=' +
            size,
          {
            method: 'POST',
            headers: { 'content-type': mime },
            body,
          },
        ),
      ),
    writes: () => writes,
  };
}
test('Edge denies unsigned, false MIME and size mismatch before storage', async () => {
  assert.equal((await edge(false).send(png())).status, 403);
  const api = edge();
  assert.equal((await api.send(Buffer.from('MZ executable'))).status, 415);
  assert.equal((await api.send(png(), 2)).status, 413);
  assert.equal((await api.send(png(), MAX_ATTACHMENT + 1)).status, 413);
  assert.equal(api.writes(), 0);
});
for (const size of [undefined, 1663789, MAX_ATTACHMENT]) {
  test('Edge accepts PNG ' + (size ?? 'small'), async () => {
    const api = edge();
    assert.equal((await api.send(png(size))).status, 200);
    assert.equal(api.writes(), 1);
  });
}
test('synthetic approved audio and text reach the validated handler only for this test', async () => {
  for (const [ext, mime, body] of [
    [
      'wav',
      'audio/wav',
      Buffer.from(
        '524946462600000057415645666d74201000000001000100401f0000803e00000200100064617461020000000000',
        'hex',
      ),
    ],
    ['txt', 'text/plain', Buffer.from('یادداشت')],
  ]) {
    const send = edge(true, ext === 'txt' ? 'unavailable' : 'clean').send;
    if (ext === 'txt') {
      assert.equal((await send(body, body.length, ext, mime)).status, 503);
      continue;
    }
    assert.equal((await send(body, body.length, ext, mime)).status, 415);
    approved.push(mime);
    try {
      assert.equal((await send(body, body.length, ext, mime)).status, 200);
    } finally {
      approved.pop();
    }
  }
});
test('cancel is scoped to the verified actor and cannot remove a committed file', async () => {
  let handler;
  const removed = [];
  const allowed = new Map([
    ['pending', 'pending'],
    ['posted', 'attached'],
    ['foreign', 'pending'],
  ]);
  const receipts = () => {
    const filters = {};
    return {
      update() {
        return this;
      },
      select() {
        return this;
      },
      delete() {
        return this;
      },
      eq(key, value) {
        filters[key] = value;
        return this;
      },
      in(key, states) {
        filters[key] = states;
        return this;
      },
      maybeSingle() {
        const owner = filters.path === 'foreign' ? 'someone-else' : 'me';
        const ok = filters.actor === owner && filters.state.includes(allowed.get(filters.path));
        return { data: ok ? { path: filters.path } : null };
      },
    };
  };
  vm.runInNewContext(code, {
    chatAttachmentQuery,
    URL,
    Response,
    Uint8Array,
    TextDecoder,
    withCors,
    Deno: { serve: (fn) => (handler = fn), env: { get: () => '' } },
    requireFullAuthAccess: async () => ({ ok: true, userId: 'me', userClient: {} }),
    createClient: () => ({
      from: receipts,
      storage: {
        from: () => ({
          remove: async (paths) => {
            removed.push(...paths);
            return { error: null };
          },
        }),
      },
    }),
  });
  for (const path of allowed.keys()) {
    const response = await handler(
      new Request('https://edge.invalid/upload?cancel=1', {
        method: 'POST',
        body: JSON.stringify({ path }),
      }),
    );
    assert.equal(response.status, 200);
  }
  assert.deepEqual(removed, ['pending']);
});

test('document storage requires a clean verdict and authorization', async () => {
  for (const [auth, verdict, status] of [
    [false, 'clean', 403],
    [true, 'reject', 415],
    [true, 'unavailable', 503],
    [true, 'clean', 200],
  ]) {
    const api = edge(auth, verdict);
    assert.equal((await api.send(Buffer.from('notes'), 5, 'txt', 'text/plain')).status, status);
    assert.equal(api.writes(), status === 200 ? 1 : 0);
  }
});

test('canonical types, compound suffix and exact private bucket allowlist', async () => {
  const { canonical, extension } = await import('../../supabase/functions/_shared/chatPolicy.ts');
  assert.equal(extension('backup.TAR.GZ'), 'tar.gz');
  assert.equal(canonical('backup.TAR.GZ', 'application/x-gzip'), 'application/gzip');
  assert.equal(canonical('report.csv', 'application/vnd.ms-excel'), 'text/csv');
  assert.equal(canonical('test.exe', 'application/octet-stream'), '');
  assert.equal(canonical('test.pdf', 'image/jpeg'), '');
  assert.equal(metadata('test.pdf', 'application/octet-stream', 100), 'TYPE');
  const sql = readFileSync('supabase/migrations/20261223230000_chat_document_types.sql', 'utf8');
  const mimes = sql
    .split('allowed_mime_types=array[')[1]
    .split(']')[0]
    .match(/[^'\s,]+/g);
  assert.deepEqual(mimes.sort(), [...new Set(approved)].sort());
  assert.ok(sql.includes("id='chat-attachments' and public=false"));
});

test('images also require scan readiness and current policy', async () => {
  for (const [proof, denied, status] of [
    ['reject', null, 415],
    ['unavailable', null, 503],
    ['clean', {code:'42501',message:'DISABLED'}, 403],
    ['clean', {code:'PGRST202'}, 503],
  ]) {
    const api = edge(true, proof, denied);
    assert.equal((await api.send(png())).status, status);
    assert.equal(api.writes(), 0);
  }
});

test('authenticated download rechecks policy, visible source and actual bytes before release', async () => {
  for (const mode of ['ok', 'unicode-name', 'unsafe-name', 'mismatch-name', 'quoted-name', 'tampered', 'revoked', 'hidden', 'unverified']) {
    let handler,
      checks = 0;
    const body = JSON.stringify({ path: 'test/spark-synthetic.txt' });
    const message = {
      select() {
        return this;
      },
      eq() {
        return this;
      },
      maybeSingle() {
        return { data: mode === 'hidden' ? null : { id: 'message', file_name: ({
          'unicode-name': 'گزارش (۱۴۰۵).txt',
          'unsafe-name': 'header.txt\r\nX-Evil: value.txt',
          'mismatch-name': 'report.exe',
          'quoted-name': 'report\".txt',
          ok: 'report.txt',
        })[mode] } };
      },
    };
    const admin = {
      rpc: async () => ({
        data:
          mode === 'unverified'
            ? null
            : {
                scope: 'direct',
                message: 'message',
                digest: 'verified',
                bytes: 5,
                revision: mode === 'revoked' ? ++checks : 1,
              },
      }),
      storage: {
        from: () => ({
          download: async () => ({ data: new Blob([mode === 'tampered' ? 'other' : 'hello']) }),
        }),
      },
    };
    vm.runInNewContext(code, {
      chatAttachmentQuery,
      URL,
      Response,
      Uint8Array,
      withCors,
      attachmentDigest: async (b) => (new TextDecoder().decode(b) === 'hello' ? 'verified' : 'changed'),
      Deno: { serve: (fn) => (handler = fn), env: { get: () => '' } },
      createClient: () => admin,
      requireFullAuthAccess: async () => ({
        ok: true,
        userId: 'reader',
        userClient: { from: () => message },
      }),
    });
    const result = await handler(
      new Request('https://edge.invalid/upload?download=1', {
        method: 'POST',
        headers: { 'content-length': String(body.length) },
        body,
      }),
    );
    const successful = ['ok', 'unicode-name', 'unsafe-name', 'mismatch-name', 'quoted-name'].includes(mode);
    assert.equal(result.status, successful ? 200 : mode === 'tampered' ? 415 : mode === 'revoked' ? 409 : 403, mode);
    if (successful) {
      assert.equal(await result.text(), 'hello');
      const disposition = result.headers.get('content-disposition');
      assert.match(disposition, /^attachment; filename="attachment\.txt"; filename\*=UTF-8''[\x21-\x7e]+$/);
      const decoded = decodeURIComponent(disposition.split("filename*=UTF-8''")[1]);
      assert.equal(decoded, mode === 'ok' ? 'report.txt' : mode === 'unicode-name' ? 'گزارش (۱۴۰۵).txt' : 'attachment.txt');
      assert.equal(result.headers.get('x-evil'), null);
      assert.equal(result.headers.get('x-content-type-options'), 'nosniff');
      assert.match(result.headers.get('cache-control'), /no-store/);
    }
  }
});

test('scanner client accepts historical CVDs but rejects malformed proofs and TLS failure', async () => {
  const { code } = await transform(readFileSync('supabase/functions/_shared/localDocumentScan.ts', 'utf8'), {
    loader: 'ts',
    format: 'cjs',
  });
  const module = { exports: {} };
  const bytes = new TextEncoder().encode('hello');
  const proof = {
    status: 'clean',
    daily: 3,
    main: 2,
    bytecode: 1,
    engine: 'ClamAV 1.4.7',
    encrypted: false,
    timestamp: Math.floor(Date.now() / 1000),
    sha256: Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex'),
  };
  let reply = proof;
  // The actual Edge worker receives only public TLS trust data via environment,
  // not a sibling file. Exercise that interface with a synthetic CA and mock
  // transport; no genuine certificate or network access is required here.
  const fixtureCA = '-----BEGIN CERTIFICATE-----\nZml4dHVyZQ==\n-----END CERTIFICATE-----\n';
  const env = {
    SPARK_SCANNER_HOST: 'spark-scan-1',
    SPARK_SCANNER_CA_B64: Buffer.from(fixtureCA).toString('base64'),
  };
  vm.runInNewContext(code, {
    module,
    crypto,
    performance,
    Uint8Array,
    ArrayBuffer,
    atob,
    AbortSignal,
    Deno: {
      env: { get: (name) => env[name] },
      createHttpClient: ({caCerts}) => {
        assert.equal(caCerts.length, 1);
        assert.equal(caCerts[0], fixtureCA);
        return { close() {} };
      },
    },
    fetch: async () => {
      if (!reply) throw new Error('test');
      return Response.json(reply);
    },
  });
  const call = () => module.exports.scanDocument(bytes, 'txt', false);
  assert.equal(await module.exports.scanDocument(bytes, 'txt', false, performance.now() - 1), 'unavailable');
  assert.equal((await call()).status, 'clean');
  for (const timestamp of [proof.timestamp - 604800, 946684800]) {
    reply = { ...proof, timestamp };
    assert.equal((await call()).status, 'clean');
  }
  for (const result of [
    { ...proof, timestamp: 0 },
    { ...proof, timestamp: proof.timestamp + 3600 },
    { ...proof, encrypted: true },
    { ...proof, sha256: 'b'.repeat(64) },
    { ...proof, engine: 'unknown' },
    { status: 'clean' },
    null,
  ]) {
    reply = result;
    assert.equal(await call(), 'unavailable');
  }
  reply = proof;
  delete env.SPARK_SCANNER_CA_B64;
  assert.equal(await call(), 'unavailable');
});

test('effective settings and admin errors expose only allowlisted data', async () => {
  let handler, adminRole = true, problem = null, formats = ['csv','zip','exe'];
  const logs = [];
  const privateData = {kinds:['document'],maxBytes:1024,encrypted:false,senders:['private-fixture'],revision:4};
  vm.runInNewContext(code, {
    chatAttachmentQuery,
    URL, Response, crypto, canonical, accept, withCors,
    console:{error:(...args)=>logs.push(args)},
    scannerFormats:async()=>formats,
    Deno:{serve:fn=>handler=fn,env:{get:()=>''}},
    createClient:()=>({rpc:async()=>({data:privateData,error:problem})}),
    requireFullAuthAccess:async()=>({ok:true,userId:'fixture',userClient:{rpc:async()=>({data:adminRole})}}),
  });
  const call = (query='policy=1')=>handler(new Request('https://edge.invalid/upload?'+query,{
    method:'POST',body:'{}',headers:{'content-length':'2'},
  }));
  const status='effective=1&conversation=11111111-1111-4111-8111-111111111111';
  assert.deepEqual(await (await call(status)).json(),{extensions:['csv'],maxBytes:1024,encrypted:false});
  formats=null;
  assert.equal((await call(status)).status,503);
  assert.equal((await call()).status,200);
  adminRole=false;
  assert.equal((await call()).status,403);
  adminRole=true;
  for(const [code,expected,message] of [['PGRST202',503,'DATABASE'],['PT409',409,'STALE'],['PT413',413,'SIZE'],['42501',403,'ACCESS']]){
    problem={code,message:'private-fixture'};
    const reply=await call();
    assert.equal(reply.status,expected);
    const value=await reply.json();
    assert.equal(value.code,message);
    if(expected===503) assert.ok(logs.some(line=>line.includes(value.trace)));
    assert.ok(!JSON.stringify([value,logs]).includes('private-fixture'));
  }
});

test('attachment changes need no typed reason and retain a server-generated audit description', async () => {
  let handler, permitted = true;
  const calls = [];
  vm.runInNewContext(code, {
    chatAttachmentQuery,
    URL, Response, crypto, withCors,
    Deno: { serve: fn => handler = fn, env: {get: () => ''} },
    requireFullAuthAccess: async () => ({
      ok: true, userId: 'fixture', userClient: { rpc: async () => ({data: permitted}) },
    }),
    createClient: () => ({rpc: async (name, args) => {
      assert.equal(name, 'spark_attachment_config');
      calls.push(args);
      return {data: {revision: 2}};
    }}),
  });
  const save = changes => {
    const body = JSON.stringify({changes});
    return handler(new Request('https://edge.invalid/upload?policy=1', {
      method: 'POST', body, headers: {'content-length': String(Buffer.byteLength(body))},
    }));
  };
  for (const change of [{enabled:true}, {stopped:true}, {stopped:false},
    {target:'fixture',allow:true}, {target:'fixture',allow:false}]) {
    const changes = {...change, revision:1};
    assert.equal((await save(changes)).status, 200);
    assert.deepEqual(calls.at(-1).changes, changes);
    assert.match(calls.at(-1).reason, /^ثبت خودکار/);
  }
  assert.equal(new Set(calls.map(c=>c.reason)).size, 5);
  assert.equal((await save([])).status, 400);
  permitted = false;
  assert.equal((await save({revision:1, stopped:false})).status, 403);
  assert.equal(calls.length, 5);
});
