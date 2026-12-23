/// <reference lib="webworker" />
/**
 * The service worker. vite.config.ts compiles this file to `dist/sw.js` on every build and bakes in
 * the build id, the base path and the list of shell files, so every deploy ships a byte-different
 * worker and the browser installs it.
 *
 * It caches the app shell only. It never serves a stale build: navigations always go to the network
 * first (bypassing the HTTP cache) and fall back to this build's cached index.html only when the
 * network fails. Gemini traffic is cross-origin and passes straight through.
 */
import { BASE, BUILD_ID, PRECACHE } from './facts';
import {
  BUILD_ID_REPLY,
  cacheNameFor,
  classifyRequest,
  isBuildIdRequest,
  staleCaches,
  type BuildIdReply,
  type FetchStrategy,
} from './strategy';

const CACHE = cacheNameFor(BUILD_ID);
const INDEX_URL = `${BASE}index.html`;

const sw = self as unknown as ServiceWorkerGlobalScope;

sw.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // `reload` skips the HTTP cache so the shell stored here is exactly this build's.
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })));
      await sw.skipWaiting();
    })(),
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(staleCaches(names, BUILD_ID).map((name) => caches.delete(name)));
      await sw.clients.claim();
    })(),
  );
});

// A page asks which build this worker belongs to, to tell a real update from a first install.
sw.addEventListener('message', (event) => {
  if (!isBuildIdRequest(event.data)) return;
  const reply: BuildIdReply = { type: BUILD_ID_REPLY, buildId: BUILD_ID };
  event.ports[0]?.postMessage(reply);
});

sw.addEventListener('fetch', (event) => {
  const request = event.request;
  const strategy: FetchStrategy = classifyRequest(
    { method: request.method, url: request.url, mode: request.mode, hasRange: request.headers.has('range') },
    { origin: sw.location.origin, base: BASE },
  );
  if (strategy === 'passthrough') return;
  if (strategy === 'navigation') event.respondWith(navigation(request));
  else if (strategy === 'asset') event.respondWith(cacheFirst(request));
  else event.respondWith(networkFirst(request));
});

/** The same navigation, but never answered from the HTTP cache. */
function uncachedNavigation(request: Request): Request {
  try {
    return new Request(request, { cache: 'no-store' });
  } catch {
    // Older engines refuse a RequestInit on a navigation request.
    return new Request(request.url, { cache: 'no-store', credentials: 'include', redirect: 'manual' });
  }
}

async function navigation(request: Request): Promise<Response> {
  try {
    return await fetch(uncachedNavigation(request));
  } catch (error) {
    const cache = await caches.open(CACHE);
    const shell = await cache.match(INDEX_URL);
    if (shell) return shell;
    throw error;
  }
}

function cacheable(response: Response): boolean {
  return response.ok && response.type === 'basic';
}

async function cacheFirst(request: Request): Promise<Response> {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (cacheable(response)) await cache.put(request, response.clone()).catch(() => undefined);
  return response;
}

async function networkFirst(request: Request): Promise<Response> {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (cacheable(response)) await cache.put(request, response.clone()).catch(() => undefined);
    return response;
  } catch (error) {
    const hit = await cache.match(request);
    if (hit) return hit;
    throw error;
  }
}
