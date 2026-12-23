import { describe, expect, it } from 'vitest';
import { createWakeLock } from '../../../src/audio';

class FakeSentinel {
  released = false;
  private onRelease: Array<() => void> = [];
  release() {
    if (!this.released) {
      this.released = true;
      for (const listener of this.onRelease) listener();
    }
    return Promise.resolve();
  }
  addEventListener(_type: 'release', listener: () => void) {
    this.onRelease.push(listener);
  }
  /** The browser drops the lock (page hidden). */
  drop() {
    void this.release();
  }
}

function setup(options: { refuse?: boolean } = {}) {
  const sentinels: FakeSentinel[] = [];
  const api = {
    request: () => {
      if (options.refuse) return Promise.reject(new Error('NotAllowedError'));
      const sentinel = new FakeSentinel();
      sentinels.push(sentinel);
      return Promise.resolve(sentinel);
    },
  };
  const listeners = new Set<() => void>();
  const doc = {
    visibilityState: 'visible',
    addEventListener: (_type: 'visibilitychange', listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: 'visibilitychange', listener: () => void) => listeners.delete(listener),
  };
  const setVisible = (visible: boolean) => {
    doc.visibilityState = visible ? 'visible' : 'hidden';
    for (const listener of [...listeners]) listener();
  };
  const lock = createWakeLock({ api, document: doc });
  return { lock, sentinels, setVisible, listeners };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('wake lock', () => {
  it('acquires the screen lock and releases it', async () => {
    const { lock, sentinels } = setup();
    await lock.acquire();
    expect(sentinels).toHaveLength(1);
    expect(sentinels[0]?.released).toBe(false);
    lock.release();
    expect(sentinels[0]?.released).toBe(true);
  });

  it('asks again when the page becomes visible after the browser dropped the lock', async () => {
    const { lock, sentinels, setVisible } = setup();
    await lock.acquire();
    setVisible(false);
    sentinels[0]?.drop();
    setVisible(true);
    await tick();
    expect(sentinels).toHaveLength(2);
    expect(sentinels[1]?.released).toBe(false);
  });

  it('does not ask again once released, and stops listening', async () => {
    const { lock, sentinels, setVisible, listeners } = setup();
    await lock.acquire();
    lock.release();
    expect(listeners.size).toBe(0);
    setVisible(true);
    await tick();
    expect(sentinels).toHaveLength(1);
  });

  it('acquiring twice keeps one lock', async () => {
    const { lock, sentinels } = setup();
    await lock.acquire();
    await lock.acquire();
    expect(sentinels).toHaveLength(1);
  });

  it('never throws when refused or when the API does not exist', async () => {
    await expect(setup({ refuse: true }).lock.acquire()).resolves.toBeUndefined();
    const none = createWakeLock({ api: null, document: null });
    await expect(none.acquire()).resolves.toBeUndefined();
    expect(() => none.release()).not.toThrow();
  });

  it('releases a lock that arrives after release was called', async () => {
    const { lock, sentinels } = setup();
    const pending = lock.acquire();
    lock.release();
    await pending;
    expect(sentinels[0]?.released).toBe(true);
  });
});
