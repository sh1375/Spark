import { createClient } from 'npm:@supabase/supabase-js@2.112.3';
import { requireFullAuthAccess } from '../_shared/requireFullAuthAccess.ts';
import { withCors } from '../_shared/cors.ts';
import { scanDocument } from '../_shared/localDocumentScan.ts';
import { documents, metadata, contentMatches, type Failure } from '../_shared/chatPolicy.ts';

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
      const admin = createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
        {
          auth: { persistSession: false, autoRefreshToken: false },
        },
      );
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
      const reader = req.body?.getReader();
      if (!reader) return fail('SIZE');
      const bytes = new Uint8Array(size);
      let offset = 0;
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
      if (offset !== size || !contentMatches(bytes, type)) return fail('CONTENT', 415);
      if (Object.hasOwn(documents, ext)) {
        const verdict = await scanDocument(bytes, ext);
        if (verdict !== 'clean')
          return verdict === 'reject' ? fail('CONTENT', 415) : fail('SCANNER', 503);
      }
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
      if ((await receipts().insert({ path, actor: userId })).error) return fail('STORAGE', 503);
      try {
        const { error } = await userClient.storage
          .from(bucket)
          .upload(path, bytes.buffer, { contentType: type, upsert: false });
        if (!error) return Response.json({ path });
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
    } catch {
      return fail('STORAGE', 503);
    }
  }),
);
