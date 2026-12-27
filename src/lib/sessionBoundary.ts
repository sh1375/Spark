import { clearPrivateUiState } from "./privateUiState.ts";
/** Session boundary cleanup. Contains no Supabase dependency; test with synthetic storage. */
export const SESSION_ENDING_EVENT = 'spark:session-ending';
export const AUTH_STORAGE_KEY = 'meeting-manager-auth';
export const NOTIFICATION_SESSION_CACHE = 'spark-notification-session-v2';
export const NOTIFICATION_EVENTS_CACHE = 'spark-notification-events-v2';
const privateKeys = new Set([
  'selectedMinuteId', 'spark_call_intent', 'user_status', 'spark_navigation_scope',
  'spark_login_identifier', 'spark_login_method', 'spark-native-password-pkce-v1', 'spark-bank-sso-pkce-v1',
]);
const privatePrefixes = [
  'urgent_dismissed_', 'dismissed_mentions_conv_', 'dismissed_mentions_ch_',
  'spark:task-view:', 'spark-browser-notifications:',
];
const authKeys = [AUTH_STORAGE_KEY, AUTH_STORAGE_KEY + '-code-verifier', AUTH_STORAGE_KEY + '-user'];
export const DEVICE_PUSH_OPT_OUT = 'spark-browser-notifications-device-off';
let scope: string | null = null;
export function isPrivateStorageKey(key: string, includeAuth: boolean): boolean {
  return privateKeys.has(key) || privatePrefixes.some(p => key.startsWith(p)) ||
    (includeAuth && authKeys.includes(key));
}
export function purgeStorage(storage: Storage | undefined, includeAuth: boolean): void {
  if (!storage) return;
  let keys: string[] = [];
  try {
    keys = Array.from({length: storage.length}, (_, i) => storage.key(i)).filter((k): k is string => k !== null);
  } catch { return; }
  // Existing per-account device opt-outs must not silently become enabled after logout.
  try {
    if (keys.some(key => key.startsWith('spark-browser-notifications:') && storage.getItem(key) === 'off'))
      storage.setItem(DEVICE_PUSH_OPT_OUT, 'off');
  } catch { /* Continue removal even if preferences cannot be written. */ }
  for (const key of keys) {
    if (isPrivateStorageKey(key, includeAuth)) {
      try { storage.removeItem(key); } catch { /* One inaccessible key must not stop other cleanup. */ }
    }
  }
}
function browserStorage(which: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try { return window[which]; } catch { return undefined; }
}
export function navigationScope(): string {
  if (scope) return scope;
  const storage = browserStorage('sessionStorage');
  try { scope = storage?.getItem('spark_navigation_scope') || null; } catch {}
  scope ||= typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16)).join('-');
  try { storage?.setItem('spark_navigation_scope', scope); } catch {}
  return scope;
}
export function clearNavigationState(href: string, state: unknown, terminate: boolean): { url: string; state: Record<string, unknown> } {
  const url = new URL(href);
  for (const key of ['mpage','minute','meeting','mtab','print','conference']) url.searchParams.delete(key);
  const next = state && typeof state === 'object' ? {...state as Record<string, unknown>} : {};
  delete next.sparkNavigationV1;
  if (terminate) { url.pathname = '/'; url.search = ''; url.hash = ''; }
  return {url: url.href, state: next};
}
export function browserSessionIdentity(session: {user?: {id?: string}; access_token?: string} | null): string | null {
  const user = session?.user?.id;
  if (!user) return null;
  try {
    const encoded = session!.access_token!.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
    const claims = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')));
    if (typeof claims.session_id === 'string') return user + ':' + claims.session_id;
  } catch {}
  // Used strictly as UI lifecycle identity, not authorization.
  return user;
}
export function purgeBrowserSession(includeAuth: boolean, terminateNavigation: boolean): void {
  scope = null;
  clearPrivateUiState();
  purgeStorage(browserStorage('localStorage'), includeAuth);
  purgeStorage(browserStorage('sessionStorage'), includeAuth);
  try {
    if (!terminateNavigation && !window.history.state?.sparkNavigationV1) return;
    const next = clearNavigationState(window.location.href, window.history.state, terminateNavigation);
    window.history.replaceState(next.state, '', next.url);
  } catch {}
}
export async function clearBrowserNotifications(isCurrent: () => boolean = () => true): Promise<void> {
  const clearCaches = async () => {
    if (!isCurrent()) return;
    try {
      if ('caches' in window) await Promise.all([
        caches.delete(NOTIFICATION_SESSION_CACHE), caches.delete(NOTIFICATION_EVENTS_CACHE),
        caches.delete('spark-notification-session-v1'), caches.delete('spark-notification-events-v1'),
      ]);
    } catch {}
  };
  // Clear directly as well as asking the worker to serialize queued notifications.
  await clearCaches();
  try {
    const worker = await navigator.serviceWorker?.getRegistration('/');
    if (!isCurrent()) return;
    worker?.active?.postMessage({type:'SPARK_SESSION_ENDED'});
    const notifications = await worker?.getNotifications();
    if (!isCurrent()) return;
    notifications?.forEach(n => n.close());
    const subscription = await worker?.pushManager?.getSubscription();
    if (subscription && isCurrent()) await subscription.unsubscribe();
  } catch {}
}
export async function finishLocalLogout(
  revoke: () => PromiseLike<{error: unknown}>,
  cleanup: () => void,
  ms = 5000,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      Promise.resolve().then(revoke),
      new Promise<{error: unknown}>(resolve => { timer = setTimeout(() => resolve({error:'timeout'}), ms); }),
    ]);
    return !result.error;
  } catch { return false; }
  finally { if (timer !== undefined) clearTimeout(timer); cleanup(); }
}
