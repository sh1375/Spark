import { useCallback, useEffect, useRef } from 'react';

const overlays = new Map<string, { close: () => void; canClose: () => boolean }>();
let sequence = 0;
const drafts = new Set<object>();
const savingDrafts = new Set<object>();

export const OVERLAY_OPENED = 'spark:overlay-opened';
export const OVERLAY_CLOSED = 'spark:overlay-closed';
export const MINUTES_TAB_CHANGED = 'spark:minutes-tab-changed';

export function dismissHistoryOverlay(id: string) {
  overlays.get(id)?.close();
}
export function hasUnsavedRouteDraft() {
  return drafts.size > 0;
}
export function confirmDiscardRouteDraft() {
  if (savingDrafts.size) {
    window.alert('ذخیره در حال انجام است. پس از پایان دوباره تلاش کنید.');
    return false;
  }
  return !hasUnsavedRouteDraft() || window.confirm('تغییرات ذخیره نشده‌اند. بدون ذخیره برگردیم؟');
}

/** Add a real browser entry for registered transient UI, not a second page. */
export function canDismissHistoryOverlay(id: string | undefined) {
  return !id || (overlays.get(id)?.canClose() ?? true);
}

export function useHistoryOverlay(open: boolean, close: () => void, canClose = () => true) {
  const latest = useRef({ close, canClose });
  latest.current = { close, canClose };
  useEffect(() => {
    if (!open) return;
    const id = 'overlay:' + ++sequence;
    overlays.set(id, { close: () => latest.current.close(), canClose: () => latest.current.canClose() });
    window.dispatchEvent(new CustomEvent(OVERLAY_OPENED, { detail: id }));
    return () => {
      overlays.delete(id);
      window.dispatchEvent(new CustomEvent(OVERLAY_CLOSED, { detail: id }));
    };
  }, [open]);
}

export function isHistoryOverlayOpen(id: string | undefined) {
  return id !== undefined && overlays.has(id);
}

/** Page-level draft registration. Call mark on edits, clear only on confirmed save. */
export function useNavigationDraft(saving = false) {
  const owner = useRef<object>({});
  const listener = useRef<((event: BeforeUnloadEvent) => void) | null>(null);
  const clear = useCallback(() => {
    drafts.delete(owner.current);
    savingDrafts.delete(owner.current);
    if (listener.current) window.removeEventListener('beforeunload', listener.current);
    listener.current = null;
  }, []);
  const mark = useCallback(() => {
    if (drafts.has(owner.current)) return;
    drafts.add(owner.current);
    listener.current = event => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', listener.current);
  }, []);
  useEffect(() => clear, [clear]);
  useEffect(() => {
    const key = owner.current;
    if (saving) savingDrafts.add(key);
    else savingDrafts.delete(key);
    return () => { savingDrafts.delete(key); };
  }, [saving]);
  return { clear, mark, confirm: () => !drafts.has(owner.current)
    || window.confirm('تغییرات ذخیره نشده‌اند. بدون ذخیره برگردیم؟') };
}
