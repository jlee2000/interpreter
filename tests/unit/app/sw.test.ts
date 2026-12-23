// The service worker: the pure request classifier, the compiled worker run against fake
// browser APIs, and the sw.js that `npm run build` wrote to dist/.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BUILD_ID_REPLY,
  BUILD_ID_REQUEST,
  buildIdFromReply,
  classifyRequest,
  staleCaches,
  type RequestFacts,
} from '../../../src/app/sw/strategy';
import { BASE_PATH, isShellOutput, isShellPublicFile, renderServiceWorker } from '../../../vite.config';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ORIGIN = 'https://owner.example';
const scope = { origin: ORIGIN, base: BASE_PATH };
const GEMINI = 'https://generativelanguage.googleapis.com';

const get = (url: string, mode = 'cors', extra: Partial<RequestFacts> = {}): RequestFacts => ({
  method: 'GET',
  url,
  mode,
  ...extra,
});

describe('request classifier', () => {
  it('sends navigations inside the app to the network first', () => {
    expect(classifyRequest(get(`${ORIGIN}/interpreter/`, 'navigate'), scope)).toBe('navigation');
    expect(classifyRequest(get(`${ORIGIN}/interpreter/?demo=1&tab=text`, 'navigate'), scope)).toBe('navigation');
  });

  it('serves hashed build files from the cache first and other app files from the network first', () => {
    expect(classifyRequest(get(`${ORIGIN}/interpreter/assets/index-abc123.js`), scope)).toBe('asset');
    expect(classifyRequest(get(`${ORIGIN}/interpreter/assets/index-abc123.css`, 'no-cors'), scope)).toBe('asset');
    expect(classifyRequest(get(`${ORIGIN}/interpreter/manifest.webmanifest`), scope)).toBe('static');
    expect(classifyRequest(get(`${ORIGIN}/interpreter/icons/icon-192.png`, 'no-cors'), scope)).toBe('static');
  });

  it('never touches cross-origin requests, in any mode, including every Gemini call', () => {
    for (const mode of ['cors', 'no-cors', 'navigate', 'same-origin']) {
      expect(classifyRequest(get(`${GEMINI}/v1beta/models/m:generateContent`, mode), scope)).toBe('passthrough');
      expect(classifyRequest(get(`https://cdn.example/lib.js`, mode), scope)).toBe('passthrough');
    }
    expect(classifyRequest({ method: 'POST', url: `${GEMINI}/v1beta/models/m:generateContent`, mode: 'cors' }, scope)).toBe(
      'passthrough',
    );
    // Same host name, other scheme or port: still another origin.
    expect(classifyRequest(get('http://owner.example/interpreter/assets/a.js'), scope)).toBe('passthrough');
    expect(classifyRequest(get('https://owner.example:8443/interpreter/assets/a.js'), scope)).toBe('passthrough');
  });

  it('never touches WebSockets, non-GET requests, range requests, other paths or the worker itself', () => {
    expect(
      classifyRequest(get('wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.Live'), scope),
    ).toBe('passthrough');
    expect(classifyRequest(get(`wss://owner.example/interpreter/socket`), scope)).toBe('passthrough');
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD', 'OPTIONS']) {
      expect(classifyRequest({ method, url: `${ORIGIN}/interpreter/`, mode: 'navigate' }, scope)).toBe('passthrough');
    }
    expect(classifyRequest(get(`${ORIGIN}/interpreter/assets/a.mp3`, 'no-cors', { hasRange: true }), scope)).toBe(
      'passthrough',
    );
    expect(classifyRequest(get(`${ORIGIN}/another-site/`, 'navigate'), scope)).toBe('passthrough');
    expect(classifyRequest(get(`${ORIGIN}/interpreter-old/assets/a.js`), scope)).toBe('passthrough');
    expect(classifyRequest(get(`${ORIGIN}/interpreter/sw.js`), scope)).toBe('passthrough');
    expect(classifyRequest(get('data:text/plain,hello'), scope)).toBe('passthrough');
    expect(classifyRequest(get('blob:https://owner.example/1234'), scope)).toBe('passthrough');
    expect(classifyRequest(get('not a url'), scope)).toBe('passthrough');
  });

  it('deletes only this app’s caches from older builds', () => {
    const names = ['interpreter-shell-old', 'interpreter-shell-new', 'another-app-cache', 'workbox-precache'];
    expect(staleCaches(names, 'new')).toEqual(['interpreter-shell-old']);
  });
});

describe('shell file selection', () => {
  it('precaches the page, its scripts and styles, the manifest and the icons, and nothing else', () => {
    expect(isShellOutput('index.html')).toBe(true);
    expect(isShellOutput('assets/index-abc.js')).toBe(true);
    expect(isShellOutput('assets/index-abc.css')).toBe(true);
    expect(isShellOutput('assets/index-abc.js.map')).toBe(false);
    expect(isShellOutput('assets/model-abc.wasm')).toBe(false);
    expect(isShellOutput('sw.js')).toBe(false);
    expect(isShellPublicFile('manifest.webmanifest')).toBe(true);
    expect(isShellPublicFile('icons/icon-192.png')).toBe(true);
    expect(isShellPublicFile('icons/favicon.svg')).toBe(true);
    expect(isShellPublicFile('sw.js')).toBe(false);
    expect(isShellPublicFile('vad/model.onnx')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The compiled worker, run against fake browser APIs
// ---------------------------------------------------------------------------

type Listener = (event: unknown) => void;

/** A Request that resolves relative URLs against the worker's origin, as a real worker does. */
class WorkerRequest extends Request {
  constructor(input: RequestInfo | URL, init?: RequestInit) {
    super(typeof input === 'string' ? new URL(input, ORIGIN).href : input, init);
  }
}

function urlOf(input: RequestInfo | URL | { url: string }): string {
  if (typeof input === 'string') return new URL(input, ORIGIN).href;
  if (input instanceof URL) return input.href;
  return input.url;
}

function fakeCaches() {
  const store = new Map<string, Map<string, Response>>();
  const open = (name: string) => {
    let entries = store.get(name);
    if (!entries) {
      entries = new Map();
      store.set(name, entries);
    }
    const cache = entries;
    return {
      match: async (request: RequestInfo | URL) => cache.get(urlOf(request))?.clone(),
      put: async (request: RequestInfo | URL, response: Response) => {
        cache.set(urlOf(request), response);
      },
      addAll: async (requests: Request[]) => {
        for (const request of requests) cache.set(request.url, await network.fetch(request));
      },
    };
  };
  const network = { fetch: (_request: Request): Promise<Response> => Promise.reject(new TypeError('unset')) };
  return {
    store,
    network,
    api: {
      open: async (name: string) => open(name),
      keys: async () => [...store.keys()],
      delete: async (name: string) => store.delete(name),
    },
  };
}

interface Sandbox {
  listeners: Map<string, Listener>;
  caches: ReturnType<typeof fakeCaches>;
  fetched: Request[];
  online: boolean;
  skipWaiting: ReturnType<typeof vi.fn>;
  claim: ReturnType<typeof vi.fn>;
}

function load(code: string): Sandbox {
  const listeners = new Map<string, Listener>();
  const caches = fakeCaches();
  const box: Sandbox = {
    listeners,
    caches,
    fetched: [],
    online: true,
    skipWaiting: vi.fn(async () => undefined),
    claim: vi.fn(async () => undefined),
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request =
      input instanceof Request ? (init ? new WorkerRequest(input, init) : input) : new WorkerRequest(urlOf(input), init);
    box.fetched.push(request);
    if (!box.online) throw new TypeError('Failed to fetch');
    const response = new Response(`network:${new URL(request.url).pathname}`, { status: 200 });
    // A same-origin response in a browser is "basic"; Node makes "default".
    Object.defineProperty(response, 'type', { value: 'basic' });
    return response;
  };
  caches.network.fetch = fetchImpl;
  const self = {
    addEventListener: (type: string, listener: Listener) => listeners.set(type, listener),
    location: new URL(`${ORIGIN}${BASE_PATH}sw.js`),
    skipWaiting: box.skipWaiting,
    clients: { claim: box.claim },
  };
  new Function('self', 'caches', 'fetch', 'Request', 'Response', code)(
    self,
    caches.api,
    fetchImpl,
    WorkerRequest,
    Response,
  );
  return box;
}

async function lifecycle(box: Sandbox, type: 'install' | 'activate') {
  const pending: Promise<unknown>[] = [];
  box.listeners.get(type)?.({ waitUntil: (promise: Promise<unknown>) => pending.push(promise) });
  await Promise.all(pending);
}

/** Dispatches a fetch event. Resolves to the response body, or null when the worker let it pass. */
async function dispatchFetch(
  box: Sandbox,
  request: { url: string; method?: string; mode?: string },
): Promise<string | null> {
  let responded: Promise<Response> | null = null;
  const event = {
    request: {
      url: request.url,
      method: request.method ?? 'GET',
      mode: request.mode ?? 'cors',
      headers: new Headers(),
      credentials: 'include',
      redirect: 'manual',
    },
    respondWith: (response: Promise<Response>) => {
      responded = response;
    },
  };
  box.listeners.get('fetch')?.(event);
  if (responded === null) return null;
  return (await (responded as Promise<Response>)).text();
}

const BUILD = 'test-20261222T000000Z-abcdef0';
const PRECACHE = [
  `${BASE_PATH}assets/index-abc.css`,
  `${BASE_PATH}assets/index-abc.js`,
  `${BASE_PATH}icons/icon-192.png`,
  `${BASE_PATH}index.html`,
  `${BASE_PATH}manifest.webmanifest`,
];

describe('compiled service worker', () => {
  let code = '';
  beforeAll(async () => {
    code = await renderServiceWorker({ root: ROOT, buildId: BUILD, base: BASE_PATH, precache: PRECACHE });
  }, 60_000);

  it('is one classic script with the build id and the shell list baked in', () => {
    expect(code).toContain(BUILD);
    for (const url of PRECACHE) expect(code).toContain(JSON.stringify(url));
    expect(code).not.toMatch(/^\s*(?:import|export)\s/m);
    expect(code).not.toContain('__SW_');
  });

  it('precaches the shell from the network, bypassing the HTTP cache, then skips waiting', async () => {
    const box = load(code);
    await lifecycle(box, 'install');
    const cached = box.caches.store.get(`interpreter-shell-${BUILD}`);
    expect([...(cached?.keys() ?? [])].sort()).toEqual(PRECACHE.map((path) => `${ORIGIN}${path}`).sort());
    expect(box.fetched.every((request) => request.cache === 'reload')).toBe(true);
    expect(box.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it('on activate deletes this app’s older caches only, then claims the open pages', async () => {
    const box = load(code);
    await box.caches.api.open('interpreter-shell-previous-build');
    await box.caches.api.open('another-app-on-this-origin');
    await lifecycle(box, 'install');
    await lifecycle(box, 'activate');
    expect([...box.caches.store.keys()].sort()).toEqual(['another-app-on-this-origin', `interpreter-shell-${BUILD}`]);
    expect(box.claim).toHaveBeenCalledTimes(1);
  });

  it('lets cross-origin, non-GET and out-of-scope requests pass straight through', async () => {
    const box = load(code);
    await lifecycle(box, 'install');
    box.fetched.length = 0;
    expect(await dispatchFetch(box, { url: `${GEMINI}/v1beta/models/m:generateContent`, method: 'POST' })).toBeNull();
    expect(await dispatchFetch(box, { url: `${GEMINI}/v1beta/models?key=redacted` })).toBeNull();
    expect(await dispatchFetch(box, { url: `${GEMINI}/`, mode: 'navigate' })).toBeNull();
    expect(await dispatchFetch(box, { url: `${ORIGIN}/interpreter/assets/index-abc.js`, method: 'POST' })).toBeNull();
    expect(await dispatchFetch(box, { url: `${ORIGIN}/elsewhere/`, mode: 'navigate' })).toBeNull();
    expect(box.fetched).toHaveLength(0);
    expect([...(box.caches.store.get(`interpreter-shell-${BUILD}`)?.keys() ?? [])].some((url) => url.startsWith(GEMINI))).toBe(
      false,
    );
  });

  it('answers navigations from the network with no-store, and with the cached shell only when offline', async () => {
    const box = load(code);
    await lifecycle(box, 'install');
    box.fetched.length = 0;

    expect(await dispatchFetch(box, { url: `${ORIGIN}/interpreter/?demo=1`, mode: 'navigate' })).toBe(
      'network:/interpreter/',
    );
    expect(box.fetched.at(-1)?.cache).toBe('no-store');

    box.online = false;
    expect(await dispatchFetch(box, { url: `${ORIGIN}/interpreter/`, mode: 'navigate' })).toBe(
      'network:/interpreter/index.html',
    );
  });

  it('answers a build-id request on the transferred port, and ignores other messages', async () => {
    const box = load(code);
    const port = { postMessage: vi.fn() };
    box.listeners.get('message')?.({ data: { type: BUILD_ID_REQUEST }, ports: [port] });
    expect(port.postMessage).toHaveBeenCalledWith({ type: BUILD_ID_REPLY, buildId: BUILD });
    expect(buildIdFromReply(port.postMessage.mock.calls[0]?.[0])).toBe(BUILD);

    port.postMessage.mockClear();
    box.listeners.get('message')?.({ data: { type: 'something-else' }, ports: [port] });
    box.listeners.get('message')?.({ data: 'text', ports: [port] });
    box.listeners.get('message')?.({ data: { type: BUILD_ID_REQUEST }, ports: [] });
    expect(port.postMessage).not.toHaveBeenCalled();
  });

  it('serves hashed assets from the cache first, and other files from the network first', async () => {
    const box = load(code);
    await lifecycle(box, 'install');
    box.fetched.length = 0;

    expect(await dispatchFetch(box, { url: `${ORIGIN}/interpreter/assets/index-abc.js` })).toBe(
      'network:/interpreter/assets/index-abc.js',
    );
    expect(box.fetched).toHaveLength(0); // answered from the precache

    expect(await dispatchFetch(box, { url: `${ORIGIN}/interpreter/assets/late-xyz.js` })).toBe(
      'network:/interpreter/assets/late-xyz.js',
    );
    expect(box.fetched).toHaveLength(1); // fetched once, then cached
    await dispatchFetch(box, { url: `${ORIGIN}/interpreter/assets/late-xyz.js` });
    expect(box.fetched).toHaveLength(1);

    await dispatchFetch(box, { url: `${ORIGIN}/interpreter/manifest.webmanifest` });
    expect(box.fetched).toHaveLength(2); // network first even though it is precached

    box.online = false;
    expect(await dispatchFetch(box, { url: `${ORIGIN}/interpreter/manifest.webmanifest` })).toBe(
      'network:/interpreter/manifest.webmanifest',
    );
  });
});

// ---------------------------------------------------------------------------
// The real build output
// ---------------------------------------------------------------------------

const DIST = join(ROOT, 'dist');
const distWorker = join(DIST, 'sw.js');

describe.runIf(existsSync(distWorker))('dist/sw.js from npm run build', () => {
  const source = existsSync(distWorker) ? readFileSync(distWorker, 'utf8') : '';
  const buildId = /var BUILD_ID = "([^"]+)"/.exec(source)?.[1] ?? '';
  const precache = JSON.parse(/var PRECACHE = (\[[\s\S]*?\]);/.exec(source)?.[1] ?? '[]') as string[];

  it('carries a build id of the form timestamp plus short hash', () => {
    expect(buildId).toMatch(/^\d{8}T\d{6}Z-[0-9a-f]{7}$/);
    expect(source.split('\n')[0]).toContain(buildId);
  });

  it('precaches files that exist in this build, all under the base path, none cross-origin', () => {
    expect(precache).toContain(`${BASE_PATH}index.html`);
    expect(precache).toContain(`${BASE_PATH}manifest.webmanifest`);
    expect(precache.some((url) => /\/assets\/index-[^/]+\.js$/.test(url))).toBe(true);
    for (const url of precache) {
      expect(url.startsWith(BASE_PATH)).toBe(true);
      expect(existsSync(join(DIST, url.slice(BASE_PATH.length)))).toBe(true);
    }
  });

  it('matches the build id the app was built with wherever the app shows it', () => {
    const bundles = readdirSync(join(DIST, 'assets'))
      .filter((name) => name.endsWith('.js'))
      .map((name) => readFileSync(join(DIST, 'assets', name), 'utf8'))
      .join('\n');
    const ids = new Set(bundles.match(/\d{8}T\d{6}Z-[0-9a-f]{7}/g) ?? []);
    for (const id of ids) expect(id).toBe(buildId);
  });
});
