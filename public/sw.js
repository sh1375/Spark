// v16 evicts entries cached under the previous permissive media-type rules.
const STATIC_CACHE = 'spark-static-v16';
const RUNTIME_CACHE = 'spark-runtime-v16';

const STATIC_ASSETS = [
  '/index.html',
  '/manifest.json',
  '/logo_spark.png',
  '/logo-ui.webp',
  '/icons/icon-512x512.png',
  '/fonts/mobile/IRANSans-Web.woff2',
  '/fonts/mobile/IRANSans-Web-Medium.woff2',
  '/fonts/mobile/Awesome-Web.woff2',
  '/fonts/mobile/Mobmenu.woff2',
  '/fonts/web/IranYekanX-Medium.woff2',
  '/fonts/web/IranYekanX-Bold.woff2',
  '/fonts/web/IranYekanX-Black.woff2',
  '/fonts/web/Fa-Solid-900.woff2',
];

function isBasicOkResponse(response) {
  if (!response || response.status !== 200 || response.type !== 'basic' || response.redirected) return false;
  const cacheControl = response.headers.get('cache-control') || '';
  const vary = response.headers.get('vary') || '';
  return !/(?:^|,)\s*(?:private|no-store)\b/i.test(cacheControl) &&
    !/(?:^|,)\s*(?:\*|authorization|cookie)\s*(?:,|$)/i.test(vary);
}

function responseMediaType(response) {
  return (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
}

function isImageResponse(response, pathname) {
  if (!isBasicOkResponse(response)) return false;
  const expected = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', svg: 'image/svg+xml', gif: 'image/gif', ico: 'image/x-icon', avif: 'image/avif' };
  const ext = pathname.split('.').pop()?.toLowerCase();
  const mediaType = responseMediaType(response);
  return (Object.hasOwn(expected, ext) && mediaType === expected[ext]) || (ext === 'ico' && mediaType === 'image/vnd.microsoft.icon');
}

function isManifestResponse(response) {
  if (!isBasicOkResponse(response)) return false;
  return ['application/manifest+json', 'application/json'].includes(responseMediaType(response));
}

function isFontResponse(response, pathname) {
  if (!isBasicOkResponse(response)) return false;
  const ext = pathname.split('.').pop()?.toLowerCase();
  const expected = {
    woff: ['font/woff', 'application/font-woff'],
    woff2: ['font/woff2', 'application/font-woff2'],
    ttf: ['font/ttf', 'application/x-font-ttf', 'application/font-sfnt'],
    otf: ['font/otf', 'application/x-font-opentype', 'application/font-sfnt'],
  };
  return Object.hasOwn(expected, ext) && expected[ext].includes(responseMediaType(response));
}

function isBundledAssetResponse(response, pathname) {
  if (!isBasicOkResponse(response)) return false;
  const ext = pathname.split('.').pop()?.toLowerCase();
  const contentType = responseMediaType(response);
  if (ext === 'js' || ext === 'mjs') return ['text/javascript', 'application/javascript'].includes(contentType);
  if (ext === 'css') return contentType === 'text/css';
  if (['woff', 'woff2', 'ttf', 'otf'].includes(ext)) return isFontResponse(response, pathname);
  if (['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif', 'ico', 'avif'].includes(ext)) return isImageResponse(response, pathname);
  // Unknown extensions are never cached, even if a server returns HTTP 200.
  return false;
}

function isValidStaticResponse(url, response) {
  const pathname = url.pathname;

  if (pathname.startsWith('/icons/')) return isImageResponse(response, pathname);

  if (
    pathname === '/logo_spark.png' ||
    pathname.endsWith('.png') ||
    pathname.endsWith('.jpg') ||
    pathname.endsWith('.jpeg') ||
    pathname.endsWith('.webp') ||
    pathname.endsWith('.svg')
  ) {
    return isImageResponse(response, pathname);
  }

  if (pathname === '/manifest.json') return isManifestResponse(response);

  if (
    pathname.startsWith('/fonts/') ||
    pathname.endsWith('.woff2') ||
    pathname.endsWith('.woff') ||
    pathname.endsWith('.ttf') ||
    pathname.endsWith('.otf')
  ) {
    return isFontResponse(response, pathname);
  }

  if (pathname.startsWith('/assets/')) return isBundledAssetResponse(response, pathname);

  return pathname === '/index.html' && isBasicOkResponse(response) && responseMediaType(response) === 'text/html';
}

async function precacheAsset(cache, assetUrl) {
  try {
    const request = new Request(assetUrl, {
      cache: 'reload',
      credentials: 'omit',
    });

    const response = await fetch(request);
    const url = new URL(assetUrl, self.location.origin);

    if (!isValidStaticResponse(url, response)) {
      console.warn('[SW] precache skipped - invalid response:', {
        url: assetUrl,
        status: response.status,
        type: response.type,
        contentType: response.headers.get('content-type'),
      });
      return;
    }

    await cache.put(assetUrl, response);
  } catch (err) {
    console.warn('[SW] precache failed:', assetUrl);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(STATIC_CACHE)
      .then((cache) => Promise.all(STATIC_ASSETS.map((assetUrl) => precacheAsset(cache, assetUrl))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  const validCaches = [STATIC_CACHE, RUNTIME_CACHE, 'spark-notification-events-v2', 'spark-notification-session-v2'];

  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('spark-') && !validCaches.includes(key))
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  try {
    if (typeof event.source?.url === 'string' && new URL(event.source.url).origin === self.location.origin && event.data?.type === 'SKIP_WAITING') self.skipWaiting();
  } catch { /* malformed or untrusted source */ }
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.headers.has('Authorization') || request.headers.has('Cookie') || url.search) return;
  // Only application shell routes and declared static asset namespaces are cacheable.
  // Authenticated data and API responses must never enter Cache Storage.

  const sensitiveSegments = [
    'login', 'mfa', 'recovery', 'reset', 'security', 'session', 'challenge', 'token',
  ];
  const pathParts = url.pathname.split('/');
  if (pathParts.some((seg) => sensitiveSegments.includes(seg.toLowerCase()))) return;

  if (url.pathname === '/e2ee-worker.js') return;

  // Navigation stays network-first. Never store an authenticated navigation
  // (including /admin) under the public shell key. Only the credential-free
  // installation fetch of /index.html is eligible as an offline fallback.
  if (request.mode === 'navigate') {
    if (url.pathname !== '/' && url.pathname !== '/index.html' &&
        url.pathname !== '/admin' && !url.pathname.startsWith('/admin/')) return;
    event.respondWith(
      fetch(request, { cache: 'no-cache' })
        .catch(async () => {
          const cachedIndex = await caches.match('/index.html', { cacheName: STATIC_CACHE });
          return cachedIndex && isValidStaticResponse(new URL('/index.html', self.location.origin), cachedIndex)
            ? cachedIndex : Response.error();
        })
    );
    return;
  }

  const isIconAsset = url.pathname.startsWith('/icons/');
  const isViteAsset = /^\/assets\/[A-Za-z0-9._-]+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/.test(url.pathname);
  const isFontAsset = url.pathname.startsWith('/fonts/');
  const isManifest = url.pathname === '/manifest.json';
  const isLogo = url.pathname === '/logo_spark.png' || url.pathname === '/logo-ui.webp';

  // Vite production assets contain a content hash in their filename. Once a
  // chunk is cached, asking the network whether that exact hash changed can
  // never produce newer content. Pure cache-first removes those repeat requests.
  if (isViteAsset) {
    event.respondWith(
      caches.match(request, { cacheName: RUNTIME_CACHE }).then(async (cached) => {
        if (cached && isBundledAssetResponse(cached, url.pathname)) return cached;

        try {
          const response = await fetch(request, { credentials: 'omit' });
          if (isBundledAssetResponse(response, url.pathname)) {
            const copy = response.clone();
            event.waitUntil(caches.open(RUNTIME_CACHE).then((cache) => cache.put(request, copy)));
          }
          return response;
        } catch {
          return Response.error();
        }
      })
    );
    return;
  }

  const isStaticAsset =
    isIconAsset || isFontAsset || isManifest || isLogo;

  // Mutable static filenames use stale-while-revalidate: paint cached content
  // immediately and refresh it in the background for the next visit.
  if (isStaticAsset) {
    event.respondWith(
      caches.match(request, { cacheName: STATIC_CACHE }).then((cached) => {
        const fetchAndUpdate = fetch(request, { credentials: 'omit' })
          .then((response) => {
            if (!isValidStaticResponse(url, response)) return response;
            const copy = response.clone();
            return caches.open(STATIC_CACHE).then((cache) => {
              void cache.put(request, copy);
              return response;
            });
          })
          .catch(() => null);

        if (cached && isValidStaticResponse(url, cached)) {
          event.waitUntil(fetchAndUpdate);
          return cached;
        }

        return fetchAndUpdate.then((response) => response || Response.error());
      })
    );
    return;
  }

  // Everything outside the explicit static allowlist is network-only.
});
