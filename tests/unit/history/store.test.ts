import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, expect, it, vi } from 'vitest';
import {
  HISTORY_DB_NAME,
  createHistoryStore,
  isPersistentHistory,
} from '../../../src/features/history/store';
import type { HistoryStore } from '../../../src/contracts';
import { conversationSession, textSession } from './sessions';

let counter = 0;
const freshName = () => `interpreter-test-${++counter}-${Math.random().toString(36).slice(2)}`;

/** The same behaviour is required of the IndexedDB store and the in-memory fallback. */
const variants: Array<[string, () => ReturnType<typeof createHistoryStore>]> = [
  ['IndexedDB', () => createHistoryStore({ dbName: freshName() })],
  ['memory', () => createHistoryStore({ memoryOnly: true })],
];

describe.each(variants)('history store (%s)', (_name, make) => {
  it('puts and gets a session', async () => {
    const store = make();
    const session = conversationSession();
    await store.put(session);
    expect(await store.get(session.id)).toEqual(session);
    expect(await store.get('missing')).toBeUndefined();
  });

  it('stores a copy, not the caller’s object', async () => {
    const store = make();
    const session = conversationSession();
    await store.put(session);
    session.title = 'changed afterwards';
    session.entries.length = 0;
    const stored = await store.get(session.id);
    expect(stored?.title).toBe('Where is the station?');
    expect(stored?.entries).toHaveLength(2);
  });

  it('lists summaries newest first by updatedAt, with entry counts and no entries', async () => {
    const store = make();
    const older = textSession({ id: 'a', updatedAt: 1000 });
    const newest = conversationSession({ id: 'b', updatedAt: 3000 });
    const middle = textSession({ id: 'c', updatedAt: 2000, entries: [] });
    await store.put(older);
    await store.put(newest);
    await store.put(middle);

    const list = await store.list();
    expect(list.map((item) => item.id)).toEqual(['b', 'c', 'a']);
    expect(list.map((item) => item.entryCount)).toEqual([2, 0, 2]);
    for (const item of list) expect(item).not.toHaveProperty('entries');
    expect(list[0]).toMatchObject({
      kind: 'conversation',
      title: 'Where is the station?',
      mode: 'two-way',
      engine: 'live',
      partnerLanguage: 'ja',
    });
  });

  it('replaces a session with the same id and re-sorts it', async () => {
    const store = make();
    await store.put(textSession({ id: 'a', updatedAt: 1000 }));
    await store.put(textSession({ id: 'b', updatedAt: 2000 }));
    await store.put(textSession({ id: 'a', updatedAt: 3000, title: 'updated' }));
    const list = await store.list();
    expect(list.map((item) => [item.id, item.title])).toEqual([
      ['a', 'updated'],
      ['b', '明日の予定どう？'],
    ]);
  });

  it('deletes one session and clears all', async () => {
    const store = make();
    await store.put(textSession({ id: 'a' }));
    await store.put(textSession({ id: 'b' }));
    await store.delete('a');
    expect((await store.list()).map((item) => item.id)).toEqual(['b']);
    await store.delete('not-there');
    await store.clear();
    expect(await store.list()).toEqual([]);
  });

  it('notifies after every put, delete and clear, and stops after unsubscribe', async () => {
    const store = make();
    await store.list();
    const seen: string[] = [];
    const unsubscribe = store.subscribe(() => {
      seen.push('change');
    });

    const put = store.put(textSession({ id: 'a' }));
    expect(seen).toEqual([]);
    await put;
    expect(seen).toHaveLength(1);
    await store.delete('a');
    expect(seen).toHaveLength(2);
    await store.clear();
    expect(seen).toHaveLength(3);

    unsubscribe();
    await store.put(textSession({ id: 'b' }));
    expect(seen).toHaveLength(3);
  });

  it('a listener can read the change it is told about', async () => {
    const store = make();
    const lists: number[] = [];
    store.subscribe(() => {
      void store.list().then((list) => lists.push(list.length));
    });
    await store.put(textSession({ id: 'a' }));
    await vi.waitFor(() => expect(lists).toEqual([1]));
  });
});

describe('history store persistence', () => {
  it('is persistent on IndexedDB and keeps sessions across instances', async () => {
    const name = freshName();
    const first = createHistoryStore({ dbName: name });
    await first.put(conversationSession());
    expect(first.persistent).toBe(true);
    expect(isPersistentHistory(first)).toBe(true);

    const second = createHistoryStore({ dbName: name });
    expect((await second.list()).map((item) => item.id)).toEqual(['conv-1']);
  });

  it('uses the interpreter database with a sessions store indexed by updatedAt', async () => {
    const store = createHistoryStore();
    await store.put(textSession());
    const db = await openDB(HISTORY_DB_NAME);
    expect([...db.objectStoreNames]).toEqual(['sessions']);
    const tx = db.transaction('sessions');
    expect(tx.store.keyPath).toBe('id');
    expect([...tx.store.indexNames]).toEqual(['updatedAt']);
    db.close();
    await store.clear();
  });

  it('says so when memory only', () => {
    const store = createHistoryStore({ memoryOnly: true });
    expect(store.persistent).toBe(false);
    expect(isPersistentHistory(store)).toBe(false);
  });

  it('treats a store without the flag as persistent', () => {
    const plain = { subscribe: () => () => undefined } as unknown as HistoryStore;
    expect(isPersistentHistory(plain)).toBe(true);
  });

  it('falls back to memory and notifies when the database fails to open', async () => {
    const name = freshName();
    // A newer version on disk makes opening version 1 fail with VersionError.
    (await openDB(name, 5)).close();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const store = createHistoryStore({ dbName: name });
    const listener = vi.fn();
    store.subscribe(listener);
    expect(await store.list()).toEqual([]);
    await vi.waitFor(() => expect(store.persistent).toBe(false));
    await vi.waitFor(() => expect(listener).toHaveBeenCalled());
    expect(warn).toHaveBeenCalledTimes(1);

    await store.put(textSession());
    expect((await store.list()).map((item) => item.id)).toEqual(['text-1']);
  });

  it('falls back to memory when indexedDB.open throws', async () => {
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('Storage is blocked', 'SecurityError');
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = createHistoryStore({ dbName: freshName() });
    await store.put(textSession());
    expect(store.persistent).toBe(false);
    expect(await store.get('text-1')).toEqual(textSession());
  });
});
