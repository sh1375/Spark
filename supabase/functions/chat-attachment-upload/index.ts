import { createClient } from 'npm:@supabase/supabase-js@2.112.3';
import { requireFullAuthAccess } from '../_shared/requireFullAuthAccess.ts';
import { withCors } from '../_shared/cors.ts';
import { scanDocument, attachmentDigest } from '../_shared/localDocumentScan.ts';
import { metadata, contentMatches, type Failure } from '../_shared/chatPolicy.ts';

const bucket = 'chat-attachments';
const fail = (code: Failure, status = 400) => Response.json({ code }, { status });
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
Deno.serve(
  withCors(async (req) => {
    if (req.method === 'OPTIONS') return new Response(null);
    if (req.method !== 'POST') return fail('ACCESS', 405);
    try {
      const { ok, userId, userClient } = await requireFullAuthAccess(req);
      if (!ok || !userId || !userClient) return fail('ACCESS', 403);
      const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const receipts = () => admin.from('chat_upload_receipts');
      // Paths can only come from the server-owned reservation table. A concurrent
      // committed message wins over cancellation, even on a lost HTTP response.
      async function clean(path: string, actor: string) {
        const { data, error } = await receipts()
          .update({ state: 'deleting' })
          .eq('actor', actor)
          .eq('path', path)
          .in('state', ['reserved', 'pending', 'deleting'])
          .select('path')
          .maybeSingle();
        if (error) return false;
        if (!data) return true;
        const result = await admin.storage.from(bucket).remove([data.path]);
        if (result.error) return false;
        return !(await receipts().delete().eq('path', data.path).eq('state', 'deleting')).error;
      }
      const query = new URL(req.url).searchParams;
      const length = req.headers.get('content-length');
      if (query.has('download') || query.has('policy')) {
        if (!length || Number(length) > 8192) return fail('SIZE', 413);
        const body = await req.json();
        if (query.has('policy')) {
          const { data, error } = await admin.rpc('spark_attachment_config', {
            a: userId,
            changes: body.changes ?? null,
            reason: body.reason ?? null,
          });
          return error || !data
            ? fail('ACCESS', 403)
            : Response.json(data, { headers: { 'Cache-Control': 'no-store' } });
        }
        const path = body.path;
        if (typeof path !== 'string' || path.length > 140) return fail('ACCESS', 403);
        const permit = async () => {
          const { data: r, error } = await admin.rpc('spark_attachment_read', {
            a: userId,
            object_path: path,
          });
          if (error || !r) return null;
          const { data: msg, error: denied } = await userClient
            .from(r.scope === 'direct' ? 'chat_messages' : 'channel_messages')
            .select('id')
            .eq('id', r.message)
            .eq('file_url', path)
            .eq('deleted_for_all', false)
            .maybeSingle();
          return denied || !msg ? null : r;
        };
        const first = await permit();
        if (!first) return fail('ACCESS', 403);
        const { data, error } = await admin.storage.from(bucket).download(path);
        if (error || !data || data.size !== first.bytes || data.size > 52428800) return fail('STORAGE', 503);
        const bytes = new Uint8Array(await data.arrayBuffer());
        if ((await attachmentDigest(bytes)) !== first.digest) return fail('CONTENT', 415);
        const last = await permit();
        if (!last || last.revision !== first.revision || last.digest !== first.digest)
          return fail('ACCESS', 403);
        return new Response(bytes, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': 'attachment',
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, no-store, max-age=0',
            Pragma: 'no-cache',
          },
        });
      }
      if (query.has('cancel')) {
        if (length !== null && Number(length) > 512) return fail('SIZE', 413);
        const reader = req.body?.getReader();
        if (!reader) return fail('TYPE');
        const buf = new Uint8Array(512);
        let used = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (used + value.length > 512) {
            await reader.cancel();
            return fail('SIZE', 413);
          }
          buf.set(value, used);
          used += value.length;
        }
        const { path } = JSON.parse(new TextDecoder().decode(buf.subarray(0, used)));
        if (typeof path !== 'string' || path.length > 140) return fail('TYPE');
        return (await clean(path, userId)) ? Response.json({ ok: true }) : fail('CLEANUP', 503);
      }
      const channel = query.get('channel');
      if (channel !== null && !uuid.test(channel)) return fail('TYPE');
      const ext = query.get('ext') ?? '';
      const size = Number(query.get('size'));
      const type = (req.headers.get('content-type') ?? '').split(';')[0].trim();
      const invalid = metadata('file.' + ext, type, size);
      if (invalid || !(ext === 'tar.gz' || /^[a-z0-9]{1,5}$/.test(ext)))
        return fail(invalid ?? 'TYPE', invalid === 'SIZE' ? 413 : 415);
      if (length !== null && Number(length) !== size) return fail('SIZE', 413);
      const destination = channel ?? query.get('conversation');
      const requestId = query.get('request');
      if (!destination || !uuid.test(destination) || !requestId || !uuid.test(requestId))
        return fail('ACCESS', 403);
      const locked = query.has('locked');
      const kind = type.startsWith('image/')
        ? 'image'
        : ['zip', 'rar', '7z', 'tar', 'gz', 'tar.gz', 'xz', 'bz2'].includes(ext)
          ? 'archive'
          : 'document';
      if (locked && !['zip', 'rar', '7z'].includes(ext)) return fail('TYPE', 415);
      // The public ingress must overwrite this header. Fallback shares one conservative budget.
      const addr =
        Deno.env.get('SPARK_TRUST_ATTACHMENT_IP') === 'true'
          ? req.headers.get('x-spark-client-ip')
          : '0.0.0.0';
      if (!addr) return fail('ACCESS', 403);
      const scanDeadline = performance.now() + 110_000;
      const { data: lease, error: denied } = await admin.rpc('spark_attachment_claim', {
        a: userId,
        d: destination,
        room: !!channel,
        k: kind,
        n: size,
        addr,
        request_id: requestId,
        locked,
      });
      if (denied || !lease) return fail('POLICY', 403);
      if (lease.error) return fail(lease.error === 'QUOTA' ? 'QUOTA' : 'BUSY', 429);
      let outcome = 'unavailable';
      try {
        const reader = req.body?.getReader();
        if (!reader) return fail('SIZE');
        const bytes = new Uint8Array(size);
        let offset = 0;
        const timeout = setTimeout(() => void reader.cancel().catch(() => {}), 30000);
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (offset + value.length > size) {
              await reader.cancel();
              return fail('SIZE', 413);
            }
            bytes.set(value, offset);
            offset += value.length;
          }
        } finally {
          clearTimeout(timeout);
        }
        const file = locked ? bytes.subarray(bytes[0] + 1) : bytes;
        if (offset !== size || !file.length || (locked && !bytes[0]) || !contentMatches(file, type)) {
          outcome = 'rejected';
          return fail('CONTENT', 415);
        }
        const verdict = await scanDocument(bytes, ext, locked, scanDeadline).finally(() => {
          if (locked) bytes.fill(0, 0, bytes[0] + 1);
        });
        if (verdict === 'reject') {
          outcome = 'rejected';
          return fail('CONTENT', 415);
        }
        if (!verdict || typeof verdict !== 'object' || verdict.status !== 'clean')
          return fail('SCANNER', 503);

        // Retry interrupted uploads in bounded batches. Never list or delete
        // objects by a caller-supplied prefix.
        const { data: expired } = await receipts()
          .select('actor,path')
          .neq('state', 'attached')
          .lt('created_at', new Date(Date.now() - 3600000).toISOString())
          .order('created_at')
          .limit(3);
        for (const row of expired ?? []) await clean(row.path, row.actor).catch(() => false);
        const path =
          (channel ? 'channels/' + channel : userId) +
          '/spark-' +
          crypto.randomUUID() +
          '.' +
          (ext === 'tar.gz' ? 'tgz' : ext);
        if (
          (
            await receipts().insert({
              path,
              actor: userId,
              job: requestId,
              scope: lease.scope,
              revision: lease.revision,
              destination,
              kind,
              bytes: file.length,
              mime: type,
              digest: verdict.sha256,
              verdict,
            })
          ).error
        )
          return fail('STORAGE', 503);
        try {
          const { error } = await admin.storage
            .from(bucket)
            .upload(path, file, { contentType: type, upsert: false, cacheControl: '0' });
          if (!error) {
            outcome = 'clean';
            return Response.json({ path });
          }
          if (!(await clean(path, userId))) return fail('CLEANUP', 503);
          const status = Number((error as { statusCode?: string }).statusCode ?? error.status);
          if (status === 413) return fail('SIZE', 413);
          if (status === 401 || status === 403 || /row.level security/i.test(error.message))
            return fail('ACCESS', 403);
          if (status === 415 || /mime type/i.test(error.message)) return fail('TYPE', 415);
          return fail('STORAGE', 502);
        } catch {
          // Ambiguous transport result stays in the retry queue until expiry.
          return fail('NETWORK', 502);
        }
      } finally {
        await admin
          .from('spark_attachment_jobs')
          .update({ status: outcome })
          .eq('id', requestId)
          .eq('status', 'pending');
      }
    } catch {
      return fail('STORAGE', 503);
    }
  }),
);
