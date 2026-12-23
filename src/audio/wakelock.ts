import type { WakeLock } from '../contracts';

/**
 * Screen Wake Lock where it exists, silently nothing elsewhere (whether it holds in a
 * home-screen app is on the phone checklist). The browser drops the lock whenever the page
 * is hidden, so it is requested again each time the page becomes visible while it is wanted.
 */

interface SentinelLike {
  released: boolean;
  release(): Promise<void>;
  addEventListener?(type: 'release', listener: () => void): void;
}

interface WakeLockApi {
  request(type: 'screen'): Promise<SentinelLike>;
}

interface DocumentLike {
  visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

export interface WakeLockOptions {
  /** Default `navigator.wakeLock`. */
  api?: WakeLockApi | null;
  /** Default `document`. */
  document?: DocumentLike | null;
}

function defaultApi(): WakeLockApi | null {
  const nav = (globalThis as { navigator?: { wakeLock?: WakeLockApi } }).navigator;
  return nav?.wakeLock ?? null;
}

function defaultDocument(): DocumentLike | null {
  return (globalThis as { document?: DocumentLike }).document ?? null;
}

export function createWakeLockImpl(options: WakeLockOptions = {}): WakeLock {
  const api = options.api === undefined ? defaultApi() : options.api;
  const doc = options.document === undefined ? defaultDocument() : options.document;
  let wanted = false;
  let sentinel: SentinelLike | null = null;
  let requesting: Promise<void> | null = null;
  let listening = false;

  const request = (): Promise<void> => {
    if (!api || !wanted) return Promise.resolve();
    if (sentinel && !sentinel.released) return Promise.resolve();
    if (doc && doc.visibilityState !== 'visible') return Promise.resolve();
    if (requesting) return requesting;
    requesting = (async () => {
      try {
        const lock = await api.request('screen');
        if (!wanted) {
          await lock.release().catch(() => undefined);
          return;
        }
        sentinel = lock;
        lock.addEventListener?.('release', () => {
          if (sentinel === lock) sentinel = null;
        });
      } catch {
        // Refused (low battery, not visible, not allowed): the app works without it.
      } finally {
        requesting = null;
      }
    })();
    return requesting;
  };

  const onVisibility = () => {
    if (doc?.visibilityState === 'visible') void request();
  };

  return {
    acquire() {
      wanted = true;
      if (doc && !listening) {
        try {
          doc.addEventListener('visibilitychange', onVisibility);
          listening = true;
        } catch {
          // No visibility events: the lock is simply not re-acquired.
        }
      }
      return request();
    },
    release() {
      wanted = false;
      if (doc && listening) {
        try {
          doc.removeEventListener('visibilitychange', onVisibility);
        } catch {
          // Ignore.
        }
        listening = false;
      }
      const lock = sentinel;
      sentinel = null;
      if (lock && !lock.released) void lock.release().catch(() => undefined);
    },
  };
}
