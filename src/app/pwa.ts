import { useSyncExternalStore } from 'react';
import { BUILD_ID_REQUEST, buildIdFromReply, isStalePage } from './sw/strategy';

/**
 * Service worker registration and the "new version is ready" signal.
 *
 * The worker (src/app/sw/worker.ts, built to `sw.js`) calls `skipWaiting` and `clients.claim`, so a
 * new deploy takes control of an open page on its own. The page then shows a banner and waits for
 * the user to reload: it never reloads by itself, because a conversation may be running.
 */

let updateReady = false;
const updateListeners = new Set<() => void>();

export function markUpdateReady(): void {
  if (updateReady) return;
  updateReady = true;
  for (const listener of [...updateListeners]) listener();
}

function subscribeUpdate(listener: () => void): () => void {
  updateListeners.add(listener);
  return () => updateListeners.delete(listener);
}

/** True once a new service worker has taken control of this page. */
export function useUpdateReady(): boolean {
  return useSyncExternalStore(
    subscribeUpdate,
    () => updateReady,
    () => false,
  );
}

/** For tests. */
export function resetUpdateReady(): void {
  updateReady = false;
}

export interface WatchOptions {
  scriptUrl: string;
  scope: string;
  doc: Document;
  win: Window;
  /** The build this page runs (`import.meta.env.VITE_BUILD_ID`). */
  buildId: string;
  onUpdateReady: () => void;
  /** Asks a worker for its build id; null when it does not answer. Tests pass a fake. */
  askBuildId?: (worker: ServiceWorker) => Promise<string | null>;
}

const ASK_TIMEOUT_MS = 5000;

/** Posts a build-id request with a MessagePort and resolves with the answer, or null after a timeout. */
export function askWorkerBuildId(worker: ServiceWorker, timeoutMs = ASK_TIMEOUT_MS): Promise<string | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => {
      channel.port1.close();
      resolve(null);
    }, timeoutMs);
    channel.port1.onmessage = (event: MessageEvent) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(buildIdFromReply(event.data));
    };
    try {
      worker.postMessage({ type: BUILD_ID_REQUEST }, [channel.port2]);
    } catch {
      clearTimeout(timer);
      resolve(null);
    }
  });
}

/**
 * Registers the worker, checks for a new one on load and whenever the page becomes visible
 * (a home-screen app is resumed far more often than it is launched), and reports when this page
 * has become stale.
 *
 * On every controller change the page asks the new controller for its build id. A different id
 * means a deploy replaced the worker under a page that is still running the old build, which can
 * no longer fetch the old build's files: that is reported. The same id means the first install, or
 * the first launch after a deploy (the page itself already came from the network as the new
 * build): not reported. Returns a function that removes the listeners.
 */
export function watchServiceWorker(container: ServiceWorkerContainer, options: WatchOptions): () => void {
  const { doc, win } = options;
  const ask = options.askBuildId ?? ((worker: ServiceWorker) => askWorkerBuildId(worker));
  let hadController = container.controller !== null;
  let registration: ServiceWorkerRegistration | null = null;
  let disposed = false;

  const onControllerChange = () => {
    const wasControlled = hadController;
    hadController = true;
    const controller = container.controller;
    if (!controller) return;
    void ask(controller).then((workerBuildId) => {
      if (!disposed && isStalePage(options.buildId, workerBuildId, wasControlled)) options.onUpdateReady();
    });
  };
  container.addEventListener('controllerchange', onControllerChange);

  const check = () => {
    registration?.update().catch(() => undefined);
  };
  const onVisibility = () => {
    if (doc.visibilityState === 'visible') check();
  };
  doc.addEventListener('visibilitychange', onVisibility);

  const register = () => {
    if (disposed) return;
    container
      .register(options.scriptUrl, { scope: options.scope, updateViaCache: 'none' })
      .then((registered) => {
        registration = registered;
        check();
      })
      .catch((error: unknown) => {
        console.warn('Service worker registration failed:', error instanceof Error ? error.message : String(error));
      });
  };
  if (doc.readyState === 'complete') register();
  else win.addEventListener('load', register, { once: true });

  return () => {
    disposed = true;
    container.removeEventListener('controllerchange', onControllerChange);
    doc.removeEventListener('visibilitychange', onVisibility);
    win.removeEventListener('load', register);
  };
}

export interface StartOptions {
  /** Default: production builds only. */
  enabled?: boolean;
  container?: ServiceWorkerContainer;
  buildId?: string;
  askBuildId?: (worker: ServiceWorker) => Promise<string | null>;
}

let started = false;

/** Production builds only, unless a test says otherwise. Safe to call more than once. */
export function startServiceWorker(options: StartOptions = {}): void {
  if (started || !(options.enabled ?? import.meta.env.PROD)) return;
  const container =
    options.container ?? (typeof navigator !== 'undefined' && 'serviceWorker' in navigator ? navigator.serviceWorker : null);
  if (!container) return;
  started = true;
  const base = import.meta.env.BASE_URL;
  const fromBuild: unknown = import.meta.env.VITE_BUILD_ID;
  watchServiceWorker(container, {
    scriptUrl: `${base}sw.js`,
    scope: base,
    doc: document,
    win: window,
    buildId: options.buildId ?? (typeof fromBuild === 'string' ? fromBuild : ''),
    onUpdateReady: markUpdateReady,
    askBuildId: options.askBuildId,
  });
}
