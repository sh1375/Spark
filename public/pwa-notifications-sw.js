// Mirror the app's same-origin navigation policy in this standalone worker.
function safeSparkActionUrl(input, base) {
  if (typeof input !== 'string' || !input || /[\u0000-\u0020\u007f\\]/.test(input) || input.startsWith('//')) return null;
  try {
    const origin = new URL(base);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) return null;
    const url = new URL(input, origin);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.origin !== origin.origin) return null;
    return url.href;
  } catch { return null; }
}
// Both Web Push and Realtime enter the same serialized, persistent deduplication
// path. A push arriving after an open-page notification must not alert twice.
let notificationQueue = Promise.resolve();
const seenInMemory = new Set();
const SESSION_CACHE='spark-notification-session-v2';
const EVENTS_CACHE='spark-notification-events-v2';
const SESSION_ENTRY='/__spark_active_notification_account__';
let sessionGeneration=0;
async function fingerprint(domain,value) {
  if(typeof value!=='string'||!value||value.length>128)return null;
  try {
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(domain+'\u0000'+value));
    return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  }catch{return null;}
}
const accountFingerprint=id=>fingerprint('spark:notification-account:v2',id);
async function activeFingerprint(value) {
  if(typeof value!=='string'||! /^[0-9a-f]{64}$/.test(value))return false;
  try { const marker=await caches.match(SESSION_ENTRY,{cacheName:SESSION_CACHE}); return Boolean(marker&&await marker.text()===value); }
  catch { return false; }
}
async function activeAccount(userId){return activeFingerprint(await accountFingerprint(userId));}
function trustedMessage(event){
  try{return typeof event.source?.url==='string'&&new URL(event.source.url).origin===self.location.origin;}
  catch{return false;}
}
async function clearNotificationSession() {
  seenInMemory.clear();
  await Promise.allSettled([caches.delete(SESSION_CACHE),caches.delete(EVENTS_CACHE),caches.delete('spark-notification-session-v1'),caches.delete('spark-notification-events-v1')]);
  try { (await self.registration.getNotifications()).forEach(n=>n.close()); } catch {}
}
async function showSparkNotification(payload) {
  const generation=sessionGeneration;
  if (!await activeAccount(payload.userId) || generation!==sessionGeneration) return;
  const id = typeof payload.notificationId === 'string' && payload.notificationId.length<=128 ? payload.notificationId : null;
  const account=await accountFingerprint(payload.userId);
  const eventFingerprint=await fingerprint('spark:notification-event:v2',id);
  if(!account||!await activeFingerprint(account)||generation!==sessionGeneration)return;
  const key = new URL(`/__spark_notification_seen__/${eventFingerprint || 'unknown'}`, self.location.origin).href;
  let cache;
  try {
    cache = await caches.open(EVENTS_CACHE);
    if (eventFingerprint && await cache.match(key)) return;
  } catch { /* Private browsing can restrict Cache Storage. */ }
  if (id && seenInMemory.has(id)) return;
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const visible = windows.filter(client => client.visibilityState === 'visible');
  const target = visible.find(client => client.focused) || visible[0];
  const actionUrl = safeSparkActionUrl(payload.actionUrl || '/', self.location.origin) || '/';
  if (generation!==sessionGeneration || !await activeAccount(payload.userId)) return;
  await self.registration.showNotification(typeof payload.title==='string'&&payload.title ? payload.title.slice(0,128) : 'اسپارک', {
    body: typeof payload.body==='string'&&payload.body ? payload.body.slice(0,512) : 'یک اعلان جدید در اسپارک دارید.',
    icon: '/icons/icon-192x192.png', badge: '/icons/icon-192x192.png',
    tag: eventFingerprint ? `spark-notification-${eventFingerprint}` : 'spark-notification',
    silent: Boolean(target),
    data: { actionUrl, accountFingerprint: account, notificationFingerprint: eventFingerprint },
  });
  if (generation!==sessionGeneration) return;
  if (id) {
    seenInMemory.add(id);
    if (seenInMemory.size > 256) seenInMemory.delete(seenInMemory.values().next().value);
    try {
      if (cache&&eventFingerprint) {
        await cache.put(key, new Response('seen'));
        const keys = await cache.keys();
        await Promise.all(keys.slice(0, Math.max(0, keys.length - 256)).map(old => cache.delete(old)));
      }
    } catch { /* In-memory deduplication still applies. */ }
  }
  // One visible client owns the custom sound. With no visible page, the OS owns it.
  target?.postMessage({ type: 'SPARK_NOTIFICATION_SHOWN', notificationId: id });
}
function enqueueNotification(payload) {
  const task = notificationQueue.catch(() => {}).then(() => showSparkNotification(payload));
  notificationQueue = task;
  return task;
}
self.addEventListener('push', event => {
  let payload = {};
  try { payload = event.data?.json?.() || {}; } catch { /* Use generic text for invalid payloads. */ }
  if (!payload || typeof payload !== 'object') payload = {};
  event.waitUntil(enqueueNotification(payload));
});
self.addEventListener('message', event => {
  if(!trustedMessage(event))return;
  if (event.data?.type==='SPARK_SESSION_ENDED') {
    ++sessionGeneration;
    notificationQueue=notificationQueue.catch(()=>{}).then(clearNotificationSession);
    event.waitUntil(notificationQueue); return;
  }
  if (event.data?.type==='SPARK_SESSION_STARTED' && typeof event.data.userId==='string' && event.data.userId.length>0 && event.data.userId.length<=128) {
    const userId=event.data.userId;
    ++sessionGeneration;
    notificationQueue=notificationQueue.catch(()=>{}).then(async()=>{
      if (!await activeAccount(userId)) await clearNotificationSession();
      const value=await accountFingerprint(userId);
      if(!value)return;
      const cache=await caches.open(SESSION_CACHE);
      await cache.put(SESSION_ENTRY,new Response(value));
    });
    event.waitUntil(notificationQueue); return;
  }
  if (event.data?.type === 'SPARK_REALTIME_NOTIFICATION' && event.data.payload) {
    event.waitUntil(enqueueNotification(event.data.payload));
  }
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const targetUrl = safeSparkActionUrl(event.notification?.data?.actionUrl || '/', self.location.origin) || new URL('/', self.location.origin).href;
  event.waitUntil((async () => {
    if (!await activeFingerprint(event.notification?.data?.accountFingerprint)) return;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if ('focus' in client) {
        if ('navigate' in client) { try { await client.navigate(targetUrl); } catch { /* Focus the existing app. */ } }
        await client.focus(); return;
      }
    }
    if (self.clients.openWindow) await self.clients.openWindow(targetUrl);
  })());
});
