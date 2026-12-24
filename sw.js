'use strict';

const CACHE_PREFIX = 'ritmo-pwa-';
const CACHE_NAME = `${CACHE_PREFIX}v1-20261224`;

const PRECACHE_ASSETS = [
  './offline.html',
  './manifest.webmanifest',
  './img/RITMO.png',
  './img/logo_ritmo.png',
  './img/icons/icon-192.png',
  './img/icons/icon-512.png',
  './img/icons/apple-touch-icon-180.png',
];

const BLOCKED_HOSTS = [
  'supabase.co',
  'brasilapi.com.br',
  'olinda.bcb.gov.br',
];

const BLOCKED_PATH_SEGMENTS = [
  '/rest/v1/',
  '/auth/v1/',
  '/functions/v1/',
  '/storage/v1/',
];

function isBlockedHost(hostname) {
  const normalized = (hostname || '').toLowerCase();
  return BLOCKED_HOSTS.some(
    (blocked) => normalized === blocked || normalized.endsWith(`.${blocked}`)
  );
}

function isBlockedPath(pathname) {
  const normalized = (pathname || '').toLowerCase();
  return BLOCKED_PATH_SEGMENTS.some((segment) => normalized.includes(segment));
}

function shouldBypassCache(request, url) {
  if (request.method !== 'GET') return true;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return true;
  if (url.origin !== self.location.origin) return true;
  if (isBlockedHost(url.hostname)) return true;
  if (isBlockedPath(url.pathname)) return true;
  if (request.headers.has('authorization')) return true;
  return false;
}

function isStaticImageAsset(url) {
  return /\.(png|jpg|jpeg|webp|svg|ico)$/i.test(url.pathname);
}

async function storeInCache(request, response) {
  if (!response || response.status !== 200 || response.type !== 'basic') {
    return;
  }
  const cache = await caches.open(CACHE_NAME);
  await cache.put(request, response.clone());
}

async function handleNavigationRequest(request) {
  try {
    const networkResponse = await fetch(request);
    await storeInCache(request, networkResponse);
    return networkResponse;
  } catch (_) {
    const cachedPage = await caches.match(request, { ignoreSearch: true });
    if (cachedPage) return cachedPage;
    const offlineFallback = await caches.match('./offline.html');
    if (offlineFallback) return offlineFallback;
    return new Response('Sem conexão com a internet.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
}

async function handleImageRequest(request) {
  const cached = await caches.match(request, { ignoreSearch: true });
  if (cached) return cached;

  const networkResponse = await fetch(request);
  await storeInCache(request, networkResponse);
  return networkResponse;
}

async function handleAppShellRequest(request) {
  try {
    const networkResponse = await fetch(request);
    await storeInCache(request, networkResponse);
    return networkResponse;
  } catch (_) {
    const cached = await caches.match(request, { ignoreSearch: true });
    if (cached) return cached;
    throw new Error('Recurso indisponível offline.');
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
            .map((oldKey) => caches.delete(oldKey))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (shouldBypassCache(request, url)) {
    return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigationRequest(request));
    return;
  }

  if (isStaticImageAsset(url)) {
    event.respondWith(handleImageRequest(request));
    return;
  }

  event.respondWith(handleAppShellRequest(request));
});
