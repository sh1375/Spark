import {
  contentMatches,
  canonical,
  extension,
  metadata,
  messages,
  type Failure,
} from '../../supabase/functions/_shared/chatPolicy';

export class AttachmentDenied extends Error {}

type Invoke = (route: string, body: Blob | { path: string }) => Promise<{ data: unknown; error: unknown }>;
type Insert = (path: string) => PromiseLike<{ error: unknown }>;

export async function uploadFailure(error: unknown): Promise<Failure> {
  const e = error as { context?: Response; status?: number; name?: string; code?: string };
  const status = e?.context?.status ?? e?.status;
  if (
    e?.code === '42501' &&
    ['DISABLED', 'STOPPED', 'DESTINATION', 'KIND', 'ENCRYPTED'].includes((error as Error).message)
  )
    return (error as Error).message as Failure;
  if (status === 413) return 'SIZE';
  if (status === 401 || e?.code === '42501') return 'ACCESS';
  if (e?.context instanceof Response) {
    const data = await e.context.json().catch(() => null);
    if (typeof data?.code === 'string' && Object.prototype.hasOwnProperty.call(messages, data.code))
      return data.code;
  }
  if (status === 409 || e?.code === 'PT409') return 'STALE';
  if (e?.code?.startsWith('PGRST')) return 'DATABASE';
  if (status === 503) return 'UNAVAILABLE';
  if (status === 422) return 'CONTENT';
  if (status === 429) return 'BUSY';
  if (status === 403) return 'ACCESS';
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
  channel: string | { conversation: string } | null,
  insert: Insert,
): Promise<string | null> {
  const route = 'chat-attachment-upload';
  const type = canonical(name, file.type.split(';')[0].trim());
  const invalid = metadata(name, type, file.size);
  if (invalid) return messages[invalid];
  let path: string;
  try {
    if (!contentMatches(new Uint8Array(await file.arrayBuffer()), type)) return messages.FORMAT;
    const params = new URLSearchParams({
      size: String(file.size),
      ext: extension(name),
    });
    if (typeof channel === 'string') params.set('channel', channel);
    else if (channel) params.set('conversation', channel.conversation);
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    params.set('request', id.replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5'));
    let payload = file.slice(0, file.size, type);
    if (['zip', 'rar', '7z'].includes(extension(name))) {
      const password = await archivePassword();
      if (password === null) return messages.CANCEL;
      if (password.length) {
        if (password.length > 255 || password.includes(0)) return messages.ARCHIVE_CONTENT;
        payload = new Blob([Uint8Array.of(password.length), new Uint8Array(password), file], { type });
        password.fill(0);
        if (payload.size > 52428800) return messages.SIZE;
        params.set('size', String(payload.size));
        params.set('locked', '1');
      }
    }
    const { data, error } = await invoke(route + '?' + params, payload);
    if (error instanceof AttachmentDenied) return error.message;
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

function archivePassword(): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.dir = 'rtl';
    dlg.className = 'rounded-xl p-6 shadow-xl max-w-sm';
    const form = document.createElement('form');
    form.method = 'dialog';
    const label = document.createElement('label');
    label.textContent = 'رمز آرشیو برای اسکن موقت (برای فایل بدون رمز خالی بگذارید)';
    const input = document.createElement('input');
    input.type = 'password';
    input.autocomplete = 'off';
    input.id = 'spark-archive-pass';
    input.maxLength = 255;
    input.className = 'block w-full border rounded my-4 p-2';
    label.append(input);
    form.append(label);
    for (const [text, value] of [
      ['بررسی و ارسال', 'send'],
      ['لغو', 'cancel'],
    ]) {
      const button = document.createElement('button');
      button.value = value;
      button.textContent = text;
      button.className = 'rounded px-4 py-2 mx-1 bg-slate-100 text-slate-900';
      form.append(button);
    }
    dlg.append(form);
    document.body.append(dlg);
    dlg.onclose = () => {
      const key = dlg.returnValue === 'send' ? new TextEncoder().encode(input.value) : null;
      input.value = '';
      dlg.remove();
      resolve(key);
    };
    dlg.showModal();
  });
}
