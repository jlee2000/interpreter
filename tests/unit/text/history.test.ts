import { describe, expect, it, vi } from 'vitest';
import type { HistoryEntry, HistorySession } from '../../../src/contracts';
import { BATCH_GAP_MS, createTextHistory, makeTitle } from '../../../src/features/text/history';
import { createMemoryHistory, SAMPLE_READ } from './fakes';

function setup() {
  const store = createMemoryHistory();
  let clock = 1_000_000;
  let ids = 0;
  const warn = vi.fn();
  const history = createTextHistory({
    store,
    now: () => clock,
    newId: () => `id-${(ids += 1)}`,
    warn,
  });
  const at = (ms: number) => {
    clock = ms;
  };
  const saved = (id: string): HistorySession => {
    const session = store.sessions.get(id);
    if (!session) throw new Error(`no session ${id}`);
    return session;
  };
  /** Every saved session as a list of entry labels, oldest first. */
  const contents = () =>
    [...store.sessions.values()]
      .sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id))
      .map((s) => s.entries.map(label));
  return { store, history, at, saved, warn, contents };
}

function label(entry: HistoryEntry): string {
  if (entry.type === 'reply') return `reply:${entry.english}${entry.backTranslation ? `+back:${entry.backTranslation}` : ''}`;
  return entry.type;
}

const reply = (english: string, extra: { backTranslation?: string; reading?: string } = {}) => ({
  english,
  reply: `${english} (ja)`,
  register: 'polite' as const,
  ...extra,
});

describe('makeTitle', () => {
  it('keeps short text and collapses whitespace', () => {
    expect(makeTitle('  Dinner\n on   Friday ')).toBe('Dinner on Friday');
  });

  it('cuts long text at a word boundary with an ellipsis', () => {
    const title = makeTitle('A friend asks whether dinner on Friday still works and suggests a later time.');
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title).toMatch(/^A friend asks whether dinner on Friday still works and…$/);
  });

  it('cuts text without spaces too', () => {
    expect(makeTitle('あ'.repeat(100)).length).toBe(60);
  });
});

describe('createTextHistory', () => {
  it('writes one text session per Read result, titled from the gist', async () => {
    const { history, saved, store } = setup();
    const id = history.recordRead('screenshots', SAMPLE_READ, 'ja');
    await history.flush();
    const session = saved(id);
    expect(session).toMatchObject({
      kind: 'text',
      partnerLanguage: 'ja',
      startedAt: 1_000_000,
      updatedAt: 1_000_000,
      entries: [{ type: 'read', input: 'screenshots', result: SAMPLE_READ }],
    });
    expect(session.title).toBe(makeTitle(SAMPLE_READ.gist));
    expect(store.put).toHaveBeenCalledTimes(1);
  });

  it('appends replies made in a thread to that thread’s session', async () => {
    const { history, saved, at } = setup();
    const id = history.recordRead('text', SAMPLE_READ, 'ja');
    at(1_000_500);
    history.recordReply({ english: 'See you at 8', reply: '8時にね', register: 'casual' }, id, 'ja');
    await history.flush();
    const session = saved(id);
    expect(session.entries).toHaveLength(2);
    expect(session.entries[1]).toEqual({ type: 'reply', english: 'See you at 8', reply: '8時にね', register: 'casual' });
    expect(session.updatedAt).toBe(1_000_500);
  });

  it('groups replies without a thread into one batch until a 30 minute gap', async () => {
    const { history, at, contents, store } = setup();
    history.recordReply(reply('Thanks'), null, 'ja');
    at(1_000_000 + BATCH_GAP_MS);
    history.recordReply(reply('Okay'), null, 'ja');
    at(1_000_000 + 2 * BATCH_GAP_MS + 1);
    history.recordReply(reply('Later'), null, 'ja');
    await history.flush();
    expect(contents()).toEqual([['reply:Thanks', 'reply:Okay'], ['reply:Later']]);
    expect([...store.sessions.values()].map((s) => s.title).sort()).toEqual(['Later', 'Thanks']);
  });

  it('starts a new batch when the partner language changes', async () => {
    const { history, contents } = setup();
    history.recordReply(reply('Hi'), null, 'ja');
    history.recordReply(reply('Hi again'), null, 'ko');
    await history.flush();
    expect(contents()).toEqual([['reply:Hi'], ['reply:Hi again']]);
  });

  it('a reply made in a thread does not join the batch', async () => {
    const { history, contents, at } = setup();
    history.recordReply(reply('A'), null, 'ja');
    at(1_000_001);
    const thread = history.recordRead('text', SAMPLE_READ, 'ja');
    at(1_000_002);
    history.recordReply(reply('B'), thread, 'ja');
    at(1_000_003);
    history.recordReply(reply('C'), null, 'ja');
    await history.flush();
    expect(contents()).toEqual([['reply:A', 'reply:C'], ['read', 'reply:B']]);
  });

  it('updates a reply entry when its back-translation and reading arrive', async () => {
    const { history, store } = setup();
    const ref = history.recordReply(reply('Thanks'), null, 'ja');
    history.updateReply(ref, reply('Thanks', { backTranslation: 'Thank you' }));
    history.updateReply(ref, reply('Thanks', { backTranslation: 'Thank you', reading: 'arigatō' }));
    await history.flush();
    expect([...store.sessions.values()].map((s) => s.entries)).toEqual([
      [
        {
          type: 'reply',
          english: 'Thanks',
          reply: 'Thanks (ja)',
          register: 'polite',
          backTranslation: 'Thank you',
          reading: 'arigatō',
        },
      ],
    ]);
  });

  it('saves in order: the last write wins', async () => {
    const { history, store } = setup();
    const ref = history.recordReply({ english: 'Thanks', reply: 'ありがとう', register: 'polite' }, null, 'ja');
    history.updateReply(ref, { english: 'Thanks', reply: 'どうも', register: 'polite' });
    await history.flush();
    const calls = store.put.mock.calls.map(([session]) => session.entries[0]);
    expect(calls).toEqual([
      { type: 'reply', english: 'Thanks', reply: 'ありがとう', register: 'polite' },
      { type: 'reply', english: 'Thanks', reply: 'どうも', register: 'polite' },
    ]);
  });

  it('swallows storage errors with a warning and keeps going', async () => {
    const { history, store, warn } = setup();
    store.put.mockRejectedValueOnce(new Error('QuotaExceededError'));
    history.recordRead('text', SAMPLE_READ, 'ja');
    const id = history.recordRead('text', SAMPLE_READ, 'ja');
    await history.flush();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(store.sessions.has(id)).toBe(true);
  });
});

describe('createTextHistory: a deletion sticks', () => {
  it('a late back-translation for a deleted reply saves nothing', async () => {
    const { history, store } = setup();
    const ref = history.recordReply(reply('Thanks'), null, 'ja');
    await history.flush();
    await store.clear();
    history.updateReply(ref, reply('Thanks', { backTranslation: 'Thank you' }));
    history.updateReply(ref, reply('Thanks', { backTranslation: 'Thank you', reading: 'arigatō' }));
    await history.flush();
    expect(store.sessions.size).toBe(0);
    expect(store.put).toHaveBeenCalledTimes(1);
  });

  it('a late back-translation for a reply in a deleted thread saves nothing', async () => {
    const { history, store } = setup();
    const thread = history.recordRead('text', SAMPLE_READ, 'ja');
    const ref = history.recordReply(reply('Yes'), thread, 'ja');
    await history.flush();
    await store.delete(thread);
    history.updateReply(ref, reply('Yes', { backTranslation: 'Yeah' }));
    await history.flush();
    expect(store.sessions.size).toBe(0);
  });

  it('a new reply in a deleted thread starts one new session holding only that reply', async () => {
    const { history, store, contents } = setup();
    const thread = history.recordRead('text', SAMPLE_READ, 'ja');
    const old = history.recordReply(reply('Earlier reply'), thread, 'ja');
    await history.flush();
    await store.delete(thread);
    const next = history.recordReply(reply('Later reply'), thread, 'ja');
    history.updateReply(old, reply('Earlier reply', { backTranslation: 'late' }));
    history.updateReply(next, reply('Later reply', { backTranslation: 'Back' }));
    await history.flush();
    expect(contents()).toEqual([['reply:Later reply+back:Back']]);
    const [session] = [...store.sessions.values()];
    expect(session!.id).not.toBe(thread);
    expect(session!.title).toBe('Later reply');
    // Further replies in that thread keep going to the new session.
    history.recordReply(reply('One more'), thread, 'ja');
    await history.flush();
    expect(contents()).toEqual([['reply:Later reply+back:Back', 'reply:One more']]);
  });

  it('after Delete all, a new reply in the same batch starts a fresh session', async () => {
    const { history, store, contents } = setup();
    history.recordReply(reply('first'), null, 'ja');
    history.recordReply(reply('second'), null, 'ja');
    await history.flush();
    await store.clear();
    history.recordReply(reply('third'), null, 'ja');
    await history.flush();
    expect(contents()).toEqual([['reply:third']]);
  });

  it('after Delete all, a new Read is one new session', async () => {
    const { history, store, contents } = setup();
    history.recordRead('text', SAMPLE_READ, 'ja');
    history.recordReply(reply('batch'), null, 'ja');
    await history.flush();
    await store.clear();
    history.recordRead('screenshots', SAMPLE_READ, 'ja');
    await history.flush();
    expect(contents()).toEqual([['read']]);
    expect([...store.sessions.values()][0]!.entries[0]).toMatchObject({ type: 'read', input: 'screenshots' });
  });

  it('deleting one session leaves the others writable', async () => {
    const { history, store, contents } = setup();
    const keep = history.recordRead('text', SAMPLE_READ, 'ja');
    const drop = history.recordRead('text', SAMPLE_READ, 'ja');
    await history.flush();
    await store.delete(drop);
    history.recordReply(reply('kept'), keep, 'ja');
    await history.flush();
    expect(contents()).toEqual([['read', 'reply:kept']]);
  });

  it('skips a write rather than risk bringing a deletion back when the store cannot be read', async () => {
    const { history, store, warn } = setup();
    const ref = history.recordReply(reply('Thanks'), null, 'ja');
    await history.flush();
    const get = vi.spyOn(store, 'get').mockRejectedValueOnce(new Error('IndexedDB read failed'));
    history.updateReply(ref, reply('Thanks', { backTranslation: 'skipped' }));
    history.updateReply(ref, reply('Thanks', { backTranslation: 'saved' }));
    await history.flush();
    expect(get).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect([...store.sessions.values()].map((s) => s.entries.map(label))).toEqual([['reply:Thanks+back:saved']]);
  });
});
