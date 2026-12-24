import type { ClipboardEvent, DragEvent } from 'react';
import toast from 'react-hot-toast';
import { useEffect, useState } from 'react';
import { supabase } from './supabase';
import { AttachmentDenied, uploadFailure } from './chatUpload';
import { accept, extension, messages } from '../../supabase/functions/_shared/chatPolicy';

const blocked = (reason: string) => ({ reason, extensions: [] as string[], maxBytes: 0, encrypted: false });
type Access = ReturnType<typeof blocked>;
export async function attachmentAccess(id: string, room: boolean): Promise<Access> {
  if (!id || !navigator.onLine) return blocked(messages.NETWORK);
  try {
    const { data, error } = await supabase.functions.invoke(
      'chat-attachment-upload?effective=1&' + (room ? 'channel=' : 'conversation=') + encodeURIComponent(id),
      { body: {}, signal: AbortSignal.timeout(8000) },
    );
    if (error) return blocked(messages[await uploadFailure(error)]);
    if (
      !Array.isArray(data?.extensions) ||
      !Number.isSafeInteger(data.maxBytes) ||
      data.maxBytes < 1 ||
      data.maxBytes > 52428800
    )
      return blocked(messages.DATABASE);
    const extensions = accept
      .split(',')
      .map((s) => s.slice(1))
      .filter((ext) => data.extensions.includes(ext));
    return extensions.length
      ? { extensions, reason: '', maxBytes: data.maxBytes, encrypted: data.encrypted === true }
      : blocked(messages.KIND);
  } catch {
    return blocked(messages.NETWORK);
  }
}

export function attachmentDenial(state: Access, name: string, size: number, locked = false) {
  if (state.reason) return state.reason;
  if (!state.extensions.includes(extension(name))) return messages.KIND;
  if (size > state.maxBytes) return messages.SIZE;
  if (locked && !state.encrypted) return messages.ENCRYPTED;
  return '';
}

export function useAttachmentAccess(id: string, room: boolean, actor: string) {
  const identity = [actor, id, room].join('/');
  const [snapshot, set] = useState<{ identity: string; value: Access }>();
  useEffect(() => {
    let generation = 0;
    const refresh = async () => {
      const current = ++generation;
      if (!actor || !id || document.hidden) {
        set(undefined);
        return;
      }
      const value = await attachmentAccess(id, room);
      if (current === generation) set({ identity, value });
    };
    void refresh();
    const timer = window.setInterval(refresh, 15000);
    const events = ['online', 'offline', 'focus', 'spark-attachment-policy'];
    events.forEach((e) => window.addEventListener(e, refresh));
    document.addEventListener('visibilitychange', refresh);
    return () => {
      ++generation;
      window.clearInterval(timer);
      events.forEach((e) => window.removeEventListener(e, refresh));
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [identity, id, room, actor]);
  const state = snapshot?.identity === identity ? snapshot.value : blocked(messages.UNKNOWN);
  return { ...state, accept: state.extensions.map((ext) => '.' + ext).join(','), disabled: !!state.reason };
}

// Run after password entry and immediately before sending any bytes.
export function checkedUpload(id: string, room: boolean, name: string) {
  return async (route: string, body: Blob | { path: string }) => {
    if (body instanceof Blob) {
      const current = await attachmentAccess(id, room);
      const reason = attachmentDenial(
        current,
        name,
        body.size,
        new URLSearchParams(route.split('?')[1]).has('locked'),
      );
      if (reason) {
        window.dispatchEvent(new Event('spark-attachment-policy'));
        return { data: null, error: new AttachmentDenied(reason) };
      }
    }
    return supabase.functions.invoke(route, { body });
  };
}

// Pasting ordinary text is untouched. Never send clipboard bytes without confirmation.
export function attachmentEvents(state: Access, busy: boolean, send: (file: File) => Promise<void>) {
  function receive(event: ClipboardEvent | DragEvent, files: FileList) {
    if (!files.length) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    const file = files[0];
    const reason = attachmentDenial(state, file.name, file.size);
    if (reason) {
      toast.error(reason);
      return;
    }
    if (files.length !== 1) {
      toast.error('هر بار یک فایل انتخاب کنید.');
      return;
    }
    if (window.confirm('این پیوست همراه با متن فعلی پیام ارسال شود؟')) void send(file);
  }
  return {
    onDragOver(event: DragEvent) {
      if (event.dataTransfer.types.includes('Files')) event.preventDefault();
    },
    onDrop(event: DragEvent) {
      receive(event, event.dataTransfer.files);
    },
    onPaste(event: ClipboardEvent) {
      receive(event, event.clipboardData.files);
    },
  };
}
