import { createClient } from 'npm:@supabase/supabase-js@2.112.3';
import { requireFullAuthAccess } from '../_shared/requireFullAuthAccess.ts';
import { chatAttachmentQuery } from '../_shared/operationQuery.ts';
import { withCors } from '../_shared/cors.ts';
import { scannerFormats, scanDocument, attachmentDigest } from '../_shared/localDocumentScan.ts';
import { accept, canonical, metadata, contentMatches, type Failure } from '../_shared/chatPolicy.ts';

const bucket = 'chat-attachments';
const fail = (code: Failure, status = 400) => Response.json({ code }, { status });
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
function attachmentAuditDescription(changes: Record<string, unknown>) {
  if ('target' in changes) {
    return changes.allow === true
      ? 'ثبت خودکار: اعطای مجوز ارسال آرشیو رمزدار'
      : 'ثبت خودکار: لغو مجوز ارسال آرشیو رمزدار';
  }
  if (Object.keys(changes).every(key => key === 'revision' || key === 'stopped') &&
      typeof changes.stopped === 'boolean') {
    return changes.stopped ? 'ثبت خودکار: توقف اضطراری پیوست‌ها' : 'ثبت خودکار: رفع توقف اضطراری پیوست‌ها';
  }
  return 'ثبت خودکار: به‌روزرسانی سیاست پیوست‌ها';
}

// File metadata is still untrusted even after the caller's access is verified.
// Use the scanner-bound object extension and a fixed ASCII fallback. Only a
// validated original filename is encoded in RFC 5987/6266 filename*.
function attachmentDisposition(path: string, original: unknown): string {
  const match = /(?:\.((?:tar\.)?gz|[a-z0-9]{1,5}))$/i.exec(path);
  const ext = match?.[1].toLowerCase() || 'bin';
  const fallback = 'attachment.' + ext;
  let name = typeof original === 'string' ? original : '';
  const suffixMatches = name.toLowerCase().endsWith('.' + ext) ||
    (ext === 'tgz' && name.toLowerCase().endsWith('.tar.gz'));
  if (!name || name.length > 255 || name.trim() !== name || !suffixMatches ||
      /[\x00-\x1f\x7f-\x9f/\\:"<>|?*\u202a-\u202e\u2066-\u2069]/u.test(name) ||
      /\.(?:exe|com|bat|cmd|js|ps1|scr|html?|svg|msi|dll)\./i.test(name) ||
      name.startsWith('.')) name = fallback;
  let encoded: string;
  try {
    encoded = encodeURIComponent(name).replace(/['()*]/g, c =>
      '%' + c.charCodeAt(0).toString(16).toUpperCase());
  } catch {
    encoded = encodeURIComponent(fallback);
  }
  return 'attachment; filename="' + fallback + '"; filename*=UTF-8\'\'' + encoded;
}

function kindOf(ext: string, type: string) {
  return type.startsWith('image/')
    ? 'image'
    : ['zip', 'rar', '7z', 'tar', 'gz', 'tar.gz', 'xz', 'bz2'].includes(ext)
      ? 'archive'
      : 'document';
}
Deno.serve(
  withCors(async (req) => {
    if (req.method === 'OPTIONS') return new Response(null);
    if (req.method !== 'POST') return fail('ACCESS', 405);
    const query = chatAttachmentQuery(req.url);
    if (!query) return fail('INVALID');

    function unavailable(code: Failure, cause?: string) {
      const trace = crypto.randomUUID();
      console.error(
        'attachment',
        trace,
        code,
        cause && /^[A-Z0-9]{5,10}$/.test(cause) ? cause : 'UNAVAILABLE',
      );
      return Response.json({ code, trace }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
    }
    function rpcFailure(error?: { code?: string; message?: string } | null) {
      const code = error?.code;
      if (code === 'PT409') return fail('STALE', 409);
      if (code === 'PT413') return fail('SIZE', 413);
      if (code === '42501' && /permission denied for/i.test(error?.message ?? ''))
        return unavailable('DATABASE', code);
      if (code === '42501' || code === 'P0002') {
        const reason = error?.message ?? '';
        return fail(
          ['DISABLED', 'STOPPED', 'DESTINATION', 'KIND', 'ENCRYPTED'].includes(reason)
            ? (reason as Failure)
            : 'ACCESS',
          403,
        );
      }
      if (['23514', '23502', '22P02', '22003'].includes(code ?? '')) return fail('INVALID', 400);
      return unavailable('DATABASE', code);
    }
    try {
      const { ok, userId, userClient, error: authError } = await requireFullAuthAccess(req, true);
      if (!ok || !userId || !userClient) {
        if (authError?.status === 503) return unavailable('DATABASE');
        return fail('ACCESS', authError?.status === 401 ? 401 : 403);
      }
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
      const length = req.headers.get('content-length');
      if (query.has('effective')) {
        const room = query.has('channel');
        const d = query.get(room ? 'channel' : 'conversation');
        if (!d || !uuid.test(d)) return fail('INVALID');
        const { data, error } = await admin.rpc('spark_attachment_effective', { a: userId, d, room });
        if (error || !Array.isArray(data?.kinds)) return rpcFailure(error);
        const enabled = await scannerFormats();
        if (!enabled) return unavailable('SCANNER');
        const extensions = accept
          .split(',')
          .map((x) => x.slice(1))
          .filter(
            (ext) => enabled.includes(ext) && data.kinds.includes(kindOf(ext, canonical('file.' + ext, ''))),
          );
        if (!extensions.length) return fail('KIND', 403);
        return Response.json(
          { extensions, maxBytes: data.maxBytes, encrypted: data.encrypted === true },
          { headers: { 'Cache-Control': 'private, no-store' } },
        );
      }
      if (query.has('download') || query.has('policy')) {
        if (!length || Number(length) > 8192) return fail('SIZE', 413);
        const body = await req.json();
        if (query.has('policy')) {
          const role = await userClient.rpc('is_current_security_admin');
          if (role.error) return rpcFailure(role.error);
          if (role.data !== true) return fail('ACCESS', 403);
          if (body.changes != null && (typeof body.changes !== 'object' || Array.isArray(body.changes)))
            return fail('INVALID');
          const { data, error } = await admin.rpc('spark_attachment_config', {
            a: userId,
            changes: body.changes ?? null,
            reason: body.changes == null ? null : attachmentAuditDescription(body.changes),
          });
          return error || !data
            ? rpcFailure(error)
            : Response.json(data, { headers: { 'Cache-Control': 'no-store' } });
        }
        const path = body.path;
        if (typeof path !== 'string' || path.length > 140) return fail('ACCESS', 403);
        const permit = async () => {
          const { data: r, error } = await admin.rpc('spark_attachment_read', {
            a: userId,
            object_path: path,
          });
          if (error) return rpcFailure(error);
          if (!r) return null;
          const { data: msg, error: denied } = await userClient
            .from(r.scope === 'direct' ? 'chat_messages' : 'channel_messages')
            .select('id,file_name')
            .eq('id', r.message)
            .eq('file_url', path)
            .eq('deleted_for_all', false)
            .maybeSingle();
          if (denied) return rpcFailure(denied);
          return !msg ? null : { ...r, filename: msg.file_name };
        };
        const first = await permit();
        if (first instanceof Response) return first;
        if (!first) return fail('ACCESS', 403);
        const { data, error } = await admin.storage.from(bucket).download(path);
        if (error || !data || data.size !== first.bytes || data.size > 52428800) return fail('STORAGE', 503);
        const bytes = new Uint8Array(await data.arrayBuffer());
        if ((await attachmentDigest(bytes)) !== first.digest) return fail('CONTENT', 415);
        const last = await permit();
        if (last instanceof Response) return last;
        if (last && last.revision !== first.revision) return fail('STALE', 409);
        if (!last || last.digest !== first.digest) return fail('ACCESS', 403);
        return new Response(bytes, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': attachmentDisposition(path, last.filename),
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
      const kind = kindOf(ext, type);
      if (locked && !['zip', 'rar', '7z'].includes(ext)) return fail('TYPE', 415);
      // The public ingress must overwrite this header. Fallback shares one conservative budget.
      const addr =
        Deno.env.get('SPARK_TRUST_ATTACHMENT_IP') === 'true'
          ? req.headers.get('x-spark-client-ip')
          : '0.0.0.0';
      if (!addr) return unavailable('DATABASE', 'PROXY');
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
      if (denied || !lease) return rpcFailure(denied);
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
          return fail('FORMAT', 415);
        }
        const verdict = await scanDocument(bytes, ext, locked, scanDeadline).finally(() => {
          if (locked) bytes.fill(0, 0, bytes[0] + 1);
        });
        if (verdict === 'busy') return fail('BUSY', 429);
        if (verdict === 'reject') {
          outcome = 'rejected';
          return fail('CONTENT', 415);
        }
        if (verdict && typeof verdict === 'object' && verdict.status === 'rejected') {
          outcome = 'rejected';
          return fail(verdict.code, verdict.code === 'FORMAT' ? 415 : 422);
        }
        if (!verdict || typeof verdict !== 'object' || verdict.status !== 'clean')
          return unavailable('SCANNER');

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
        const { data: storageQuota, error: storageQuotaError } = await admin.rpc('spark_reserve_attachment_storage_v1', {
          p_actor: userId, p_bucket: bucket, p_path: path, p_bytes: file.length,
        });
        if (storageQuotaError) return unavailable('DATABASE');
        if (storageQuota !== true) return fail('QUOTA', 429);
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
          return unavailable('DATABASE');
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
    } catch (error) {
      if (error instanceof SyntaxError) return fail('INVALID');
      return unavailable('DATABASE');
    }
  }),
);
