import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHash, webcrypto } from 'node:crypto';
const accountHash=(id:string)=>createHash('sha256').update('spark:notification-account:v2\u0000'+id).digest('hex');
const eventHash=(id:string)=>createHash('sha256').update('spark:notification-event:v2\u0000'+id).digest('hex');
const source = readFileSync(new URL('../../public/pwa-notifications-sw.js', import.meta.url), 'utf8');
const ACCOUNT = 'owner';
const SESSION_CACHE = 'spark-notification-session-v2';
const SESSION_ENTRY = '/__spark_active_notification_account__';
const EVENTS_CACHE = 'spark-notification-events-v2';
function harness(cache = new Map<string, Response>(), visible = true, failFirst = false) {
  const stores = new Map<string, Map<string, Response>>([
    [EVENTS_CACHE, cache], [SESSION_CACHE, new Map([[SESSION_ENTRY, new Response(accountHash(ACCOUNT))]])],
  ]);
  const storeFor = (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    return stores.get(name)!;
  };
  const handlers = new Map<string, Function>();
  const shown: any[] = [], sounds: any[] = [], navigations: string[] = [];
  let attempts = 0;
  const client = { visibilityState: visible ? 'visible' : 'hidden', focused: true, postMessage: (v: any) => sounds.push(v), navigate: async (url: string) => navigations.push(url), focus: async () => {} };
  const self = { location: { origin: 'https://spark.test' }, registration: { async getNotifications() { return []; }, async showNotification(title: string, options: any) { if (failFirst && attempts++ === 0) throw Error('temporary error'); shown.push({ title, ...options }); } }, clients: { matchAll: async () => [client, { ...client, focused: false }], openWindow: async () => {} }, addEventListener: (name: string, handler: Function) => handlers.set(name, handler) };
  vm.runInNewContext(source, { self, URL, Response, crypto:webcrypto, TextEncoder, caches: {
    match: async (key: string, options: { cacheName: string }) => stores.get(options.cacheName)?.get(key)?.clone(),
    delete: async (name: string) => stores.delete(name),
    open: async (name: string) => {
      const storage = storeFor(name);
      return { match: async (key: string) => storage.get(key)?.clone(), put: async (key: string, value: Response) => { storage.set(key, value.clone()); }, keys: async () => [...storage.keys()], delete: async (key: string) => storage.delete(key) };
    },
  } });
  const dispatch = (type: string, payload: any) => new Promise<void>((resolve, reject) => {
    const event = type === 'push' ? { data: { json: () => payload } } : type === 'session' ? { data: payload } : type === 'message' ? { data: { type: 'SPARK_REALTIME_NOTIFICATION', payload } } : { notification: { data: payload, close() {} } };
    handlers.get(type === 'session' ? 'message' : type)!({ ...event, source: {url:'https://spark.test/'}, waitUntil: (promise: Promise<void>) => promise.then(resolve, reject) });
  });
  return { dispatch, shown, sounds, cache, navigations };
}
test('parallel Realtime/Push duplicates alert once, persist across worker restarts and sound in one visible tab', async () => {
  const h = harness(); const payload = { userId: ACCOUNT, notificationId: 'one', actionUrl: '/?page=minutes-detail' };
  await Promise.all([h.dispatch('push', payload), h.dispatch('message', payload)]);
  assert.equal(h.shown.length, 1); assert.equal(h.sounds.length, 1); assert.equal(h.shown[0].silent, true);
  const restarted = harness(h.cache); await restarted.dispatch('push', payload); assert.equal(restarted.shown.length, 0);
});
test('background notifications leave sound to OS and reject off-origin click destinations', async () => {
  const h = harness(undefined, false);
  await h.dispatch('push', { userId: ACCOUNT, notificationId: 'background', actionUrl: 'https://outside.test' });
  assert.equal(h.shown[0].silent, false); assert.equal(h.sounds.length, 0);
  await h.dispatch('notificationclick', { accountFingerprint: accountHash(ACCOUNT), actionUrl: 'https://outside.test' });
  assert.equal(h.navigations[0], 'https://spark.test/');
});
test('failed notification display can retry and the serialized queue continues', async () => {
  const h = harness(undefined, true, true); const payload = { userId: ACCOUNT, notificationId: 'retry' };
  await assert.rejects(h.dispatch('push', payload)); await h.dispatch('message', payload);
  assert.equal(h.shown.length, 1); assert.equal(h.sounds.length, 1);
});
test('deduplication storage stays bounded', async () => {
  const h = harness();
  for (let i = 0; i < 260; i++) await h.dispatch('push', { userId: ACCOUNT, notificationId: String(i) });
  assert.equal(h.cache.size, 256);
  assert.ok([...h.cache.keys()].every(k=>/\/[0-9a-f]{64}$/.test(k)));
});


test('service worker preserves the subject supplied by either Realtime or background Push', async () => {
  const h=harness();
  await h.dispatch('message',{userId: ACCOUNT,notificationId:'subject-realtime',title:'اسپارک',body:'یادآوری یادداشت'});
  await h.dispatch('push',{userId: ACCOUNT,notificationId:'subject-push',title:'اسپارک',body:'زمان جلسه تغییر کرد'});
  assert.equal(h.shown[0].body,'یادآوری یادداشت');assert.equal(h.shown[1].body,'زمان جلسه تغییر کرد');
});


test('account gate suppresses missing/wrong user, old-account clicks and post-logout notifications', async () => {
  const h = harness();
  await h.dispatch('push', {notificationId: 'missing'});
  await h.dispatch('push', {userId: 'other', notificationId: 'wrong'});
  await h.dispatch('notificationclick', {accountFingerprint: accountHash('other'), actionUrl: '/private'});
  assert.equal(h.shown.length, 0); assert.equal(h.navigations.length, 0);
  await h.dispatch('session', {type: 'SPARK_SESSION_ENDED'});
  await h.dispatch('push', {userId: ACCOUNT, notificationId: 'late'});
  assert.equal(h.shown.length, 0);
  await h.dispatch('session', {type: 'SPARK_SESSION_STARTED', userId: 'new-owner'});
  await h.dispatch('push', {userId: ACCOUNT, notificationId: 'old'});
  await h.dispatch('push', {userId: 'new-owner', notificationId: 'new', actionUrl: 'blob:https://spark.test/unsafe'});
  assert.equal(h.shown.length, 1);
  assert.equal(h.shown[0].data.notificationFingerprint, eventHash('new'));
  assert.equal(h.shown[0].data.userId, undefined);
  assert.equal(h.shown[0].data.notificationId, undefined);
  assert.equal(h.shown[0].data.actionUrl, '/');
  await h.dispatch('notificationclick', {accountFingerprint: accountHash('new-owner'), actionUrl: 'blob:https://spark.test/unsafe'});
  assert.equal(h.navigations[0], 'https://spark.test/');
});
