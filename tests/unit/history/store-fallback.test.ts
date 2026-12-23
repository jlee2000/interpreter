import { afterEach, describe, expect, it, vi } from 'vitest';

// An IndexedDB open that never finishes, as iOS Safari has done.
vi.mock('idb', () => ({ openDB: vi.fn(() => new Promise(() => undefined)) }));

const { createHistoryStore } = await import('../../../src/features/history/store');
const { textSession } = await import('./sessions');

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('history store fallback', () => {
  it('uses memory when the environment has no IndexedDB at all', async () => {
    vi.stubGlobal('indexedDB', undefined);
    const store = createHistoryStore();
    expect(store.persistent).toBe(false);
    await store.put(textSession());
    expect(await store.list()).toHaveLength(1);
  });

  it('gives up on an open that hangs and keeps working in memory', async () => {
    vi.stubGlobal('indexedDB', {});
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = createHistoryStore({ openTimeoutMs: 30 });
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.persistent).toBe(true);

    await store.put(textSession());
    expect(store.persistent).toBe(false);
    expect(await store.list()).toHaveLength(1);
    await vi.waitFor(() => expect(listener).toHaveBeenCalledTimes(2));
  });
});
