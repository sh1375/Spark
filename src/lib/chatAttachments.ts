import toast from 'react-hot-toast';
import { canonical, documents, extension } from '../../supabase/functions/_shared/chatPolicy';

import { useEffect, useState } from 'react';
import { supabase } from './supabase';

export function downloadOnly(path?: string | null) {
  const ext = extension(extractChatAttachmentPath(path) || '');
  return ext === 'tgz' || Object.prototype.hasOwnProperty.call(documents, ext);
}

const BUCKET = 'chat-attachments';
export function extractChatAttachmentPath(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^https?:\/\//i.test(trimmed)) return trimmed.replace(/^\/+/, '');

  try {
    const url = new URL(trimmed);
    const markers = [
      `/storage/v1/object/public/${BUCKET}/`,
      `/storage/v1/object/sign/${BUCKET}/`,
      `/storage/v1/object/authenticated/${BUCKET}/`,
    ];
    const marker = markers.find((candidate) => url.pathname.includes(candidate));
    if (!marker) return null;
    return decodeURIComponent(url.pathname.split(marker)[1] || '').replace(/^\/+/, '') || null;
  } catch {
    return null;
  }
}

export async function fetchAttachment(path: string) {
  const { data, error } = await supabase.functions.invoke('chat-attachment-upload?download=1', {
    body: { path },
  });
  if (error || !(data instanceof Blob)) throw new Error('دریافت پیوست ممکن نیست.');
  return data;
}

export async function saveAttachment(path: string, name?: string | null) {
  try {
    const blob = await fetchAttachment(path);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download =
      name && extension(name) === extension(path) ? name : path.split('/').pop() || 'attachment';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch {
    toast.error('دانلود متوقف شده یا دسترسی به پیوست امکان‌پذیر نیست.');
  }
}

export function useChatAttachmentUrl(value: string | null | undefined) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!value || downloadOnly(value)) return;
    let active = true,
      current = '';
    void fetchAttachment(value)
      .then((blob) => {
        if (!active) return;
        const mime = canonical(value, '');
        if (!mime.startsWith('image/')) return;
        current = URL.createObjectURL(blob.slice(0, blob.size, mime));
        setUrl(current);
      })
      .catch(() => {});
    return () => {
      active = false;
      if (current) URL.revokeObjectURL(current);
    };
  }, [value]);
  return url;
}
