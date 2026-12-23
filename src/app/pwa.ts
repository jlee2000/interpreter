import { useSyncExternalStore } from 'react';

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
  onUpdateReady: () => void;
}

/**
 * Registers the worker, checks for a new one on load and whenever the page becomes visible
 * (a home-screen app is resumed far more often than it is launched), and reports a controller
 * change. The first install also changes the controller (from none to the first worker): that one
 * is not an update and is not reported. Returns a function that removes the listeners.
 */
export function watchServiceWorker(container: ServiceWorkerContainer, options: WatchOptions): () => void {
  const { doc, win } = options;
  let hadController = container.controller !== null;
  let registration: ServiceWorkerRegistration | null = null;
  let disposed = false;

  const onControllerChange = () => {
    if (hadController) options.onUpdateReady();
    hadController = true;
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

let started = false;

/** Production builds only. Safe to call more than once. */
export function startServiceWorker(): void {
  if (started || !import.meta.env.PROD) return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  started = true;
  const base = import.meta.env.BASE_URL;
  watchServiceWorker(navigator.serviceWorker, {
    scriptUrl: `${base}sw.js`,
    scope: base,
    doc: document,
    win: window,
    onUpdateReady: markUpdateReady,
  });
}
