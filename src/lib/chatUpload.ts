import {
  contentMatches,
  canonical,
  extension,
  metadata,
  messages,
  type Failure,
} from '../../supabase/functions/_shared/chatPolicy';

type Invoke = (
  route: string,
  body: Blob | { path: string },
) => Promise<{ data: unknown; error: unknown }>;
type Insert = (path: string) => PromiseLike<{ error: unknown }>;

export async function uploadFailure(error: unknown): Promise<Failure> {
  const e = error as { context?: Response; status?: number; name?: string; code?: string };
  const status = e?.context?.status ?? e?.status;
  if (status === 413) return 'SIZE';
  if (status === 401 || status === 403 || e?.code === '42501') return 'ACCESS';
  if (e?.context instanceof Response) {
    const data = await e.context.json().catch(() => null);
    if (typeof data?.code === 'string' && Object.prototype.hasOwnProperty.call(messages, data.code))
      return data.code;
  }
  if (status === 415) return 'TYPE';
  if (
    error instanceof TypeError ||
    e?.name === 'FunctionsFetchError' ||
    e?.name === 'AbortError' ||
    e?.code === ''
  )
    return 'NETWORK';
  return 'STORAGE';
}

// Only message insertion is inside the compensation boundary. Notification or
// rendering errors after commit must never delete the attachment.
export async function persistAttachment(
  invoke: Invoke,
  file: Blob,
  name: string,
  channel: string | null,
  insert: Insert,
): Promise<string | null> {
  const route = 'chat-attachment-upload';
  const type = canonical(name, file.type.split(';')[0].trim());
  const invalid = metadata(name, type, file.size);
  if (invalid) return messages[invalid];
  let path: string;
  try {
    if (!contentMatches(new Uint8Array(await file.arrayBuffer()), type)) return messages.CONTENT;
    const params = new URLSearchParams({
      size: String(file.size),
      ext: extension(name),
    });
    if (channel) params.set('channel', channel);
    const { data, error } = await invoke(route + '?' + params, file.slice(0, file.size, type));
    if (error) return messages[await uploadFailure(error)];
    const candidate = (data as { path?: string })?.path;
    if (!candidate || typeof candidate !== 'string') return messages.STORAGE;
    path = candidate;
  } catch (error) {
    return messages[await uploadFailure(error)];
  }
  let failure: Failure;
  try {
    const { error } = await insert(path);
    if (!error) return null;
    failure = await uploadFailure(error);
    if (failure === 'STORAGE') failure = 'MESSAGE';
  } catch (error) {
    failure = await uploadFailure(error);
  }
  try {
    const { error } = await invoke(route + '?cancel=1', { path });
    if (error) return messages.CLEANUP;
  } catch {
    return messages.CLEANUP;
  }
  return messages[failure];
}
