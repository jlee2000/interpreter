/**
 * Pure decisions for the service worker (src/app/sw/worker.ts), kept apart so they can be unit tested.
 *
 * - `navigation`: network first with `cache: 'no-store'`; the cached index.html only when the network fails.
 * - `asset`: hashed build files under `assets/`: cache first.
 * - `static`: other same-origin GET requests inside the scope (manifest, icons): network first, cache fallback.
 * - `passthrough`: the worker does not call `respondWith`, so the browser handles the request as if
 *   there were no worker. Cross-origin requests (every Gemini call), non-GET requests and anything
 *   outside the app's path always pass through. WebSockets never reach a fetch handler at all.
 */
export type FetchStrategy = 'navigation' | 'asset' | 'static' | 'passthrough';

export interface RequestFacts {
  method: string;
  url: string;
  /** `Request.mode`: `navigate`, `cors`, `no-cors`, `same-origin`. */
  mode: string;
  /** True when the request carries a `Range` header (media seeking): never served from cache. */
  hasRange?: boolean;
}

export interface ScopeFacts {
  /** The worker's own origin, `self.location.origin`. */
  origin: string;
  /** The app's base path with a trailing slash, `/interpreter/`. */
  base: string;
}

/** Every cache this app creates starts with this, so the worker never deletes another app's caches on the same origin. */
export const CACHE_PREFIX = 'interpreter-shell-';

export function cacheNameFor(buildId: string): string {
  return `${CACHE_PREFIX}${buildId}`;
}

/** True for caches made by any build of this app. */
export function isOwnCache(name: string): boolean {
  return name.startsWith(CACHE_PREFIX);
}

/** The caches an activating worker deletes: every one of ours that is not this build's. */
export function staleCaches(names: readonly string[], buildId: string): string[] {
  const current = cacheNameFor(buildId);
  return names.filter((name) => isOwnCache(name) && name !== current);
}

export function classifyRequest(request: RequestFacts, scope: ScopeFacts): FetchStrategy {
  if (request.method.toUpperCase() !== 'GET') return 'passthrough';

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return 'passthrough';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'passthrough';
  if (url.origin !== scope.origin) return 'passthrough';
  if (!url.pathname.startsWith(scope.base)) return 'passthrough';

  if (request.mode === 'navigate') return 'navigation';
  if (request.hasRange) return 'passthrough';

  const path = url.pathname.slice(scope.base.length);
  if (path === 'sw.js') return 'passthrough';
  if (path.startsWith('assets/')) return 'asset';
  return 'static';
}

/** A page posts `{ type: BUILD_ID_REQUEST }` with a MessagePort; the worker answers on the port. */
export const BUILD_ID_REQUEST = 'interpreter:build-id-request';
export const BUILD_ID_REPLY = 'interpreter:build-id';

export interface BuildIdReply {
  type: typeof BUILD_ID_REPLY;
  buildId: string;
}

export function isBuildIdRequest(data: unknown): boolean {
  return typeof data === 'object' && data !== null && (data as { type?: unknown }).type === BUILD_ID_REQUEST;
}

export function buildIdFromReply(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const reply = data as { type?: unknown; buildId?: unknown };
  return reply.type === BUILD_ID_REPLY && typeof reply.buildId === 'string' ? reply.buildId : null;
}

/**
 * After a controller change: does this page run an older build than the worker now in charge?
 * The worker's own build id decides. The first install and the first launch after a deploy (the
 * page already came from the network as the new build) are not updates. Only when the worker
 * cannot say (`null`) does the old rule apply: a page that already had a controller is stale.
 */
export function isStalePage(pageBuildId: string, workerBuildId: string | null, pageWasControlled: boolean): boolean {
  if (workerBuildId === null) return pageWasControlled;
  return workerBuildId !== pageBuildId;
}
