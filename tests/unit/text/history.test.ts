import { describe, expect, it, vi } from 'vitest';
import type { HistorySession } from '../../../src/contracts';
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
  return { store, history, at, saved, warn, now: () => clock };
}

describe('makeTitle', () => {
  it('keeps short text and collapses whitespace', () => {
    expect(makeTitle('  Dinner\n on   Friday ')).toBe('Dinner on Friday');
  });

  it('cuts long text at a word boundary with an ellipsis', () => {
    const title = makeTitle('A friend asks whether dinner on Friday still works and suggests a later time.');
    expect(title.length).toBeLessThanOrEqual(60);
    expect(title.endsWith('…')).toBe(true);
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
    const ref = history.recordReply({ english: 'See you at 8', reply: '8時にね', register: 'casual' }, id, 'ja');
    await history.flush();
    expect(ref).toEqual({ sessionId: id, index: 1 });
    const session = saved(id);
    expect(session.entries).toHaveLength(2);
    expect(session.entries[1]).toEqual({ type: 'reply', english: 'See you at 8', reply: '8時にね', register: 'casual' });
    expect(session.updatedAt).toBe(1_000_500);
  });

  it('groups replies without a thread into one batch until a 30 minute gap', async () => {
    const { history, at, saved } = setup();
    const first = history.recordReply({ english: 'Thanks', reply: 'ありがとう', register: 'polite' }, null, 'ja');
    at(1_000_000 + BATCH_GAP_MS);
    const second = history.recordReply({ english: 'Okay', reply: 'わかりました', register: 'polite' }, null, 'ja');
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.index).toBe(1);
    at(1_000_000 + 2 * BATCH_GAP_MS + 1);
    const third = history.recordReply({ english: 'Later', reply: 'またね', register: 'casual' }, null, 'ja');
    expect(third.sessionId).not.toBe(first.sessionId);
    expect(third.index).toBe(0);
    await history.flush();
    expect(saved(first.sessionId).title).toBe('Thanks');
    expect(saved(first.sessionId).entries).toHaveLength(2);
    expect(saved(third.sessionId).entries).toHaveLength(1);
  });

  it('starts a new batch when the partner language changes', () => {
    const { history } = setup();
    const a = history.recordReply({ english: 'Hi', reply: 'こんにちは', register: 'polite' }, null, 'ja');
    const b = history.recordReply({ english: 'Hi', reply: '안녕하세요', register: 'polite' }, null, 'ko');
    expect(b.sessionId).not.toBe(a.sessionId);
  });

  it('a reply made in a thread does not join the batch', () => {
    const { history } = setup();
    const batch = history.recordReply({ english: 'A', reply: 'あ', register: 'polite' }, null, 'ja');
    const thread = history.recordRead('text', SAMPLE_READ, 'ja');
    history.recordReply({ english: 'B', reply: 'い', register: 'polite' }, thread, 'ja');
    const next = history.recordReply({ english: 'C', reply: 'う', register: 'polite' }, null, 'ja');
    expect(next).toEqual({ sessionId: batch.sessionId, index: 1 });
  });

  it('updates a reply entry when its back-translation and reading arrive', async () => {
    const { history, saved } = setup();
    const ref = history.recordReply({ english: 'Thanks', reply: 'ありがとう', register: 'polite' }, null, 'ja');
    history.updateReply(ref, { english: 'Thanks', reply: 'ありがとう', register: 'polite', backTranslation: 'Thank you' });
    history.updateReply(ref, {
      english: 'Thanks',
      reply: 'ありがとう',
      register: 'polite',
      backTranslation: 'Thank you',
      reading: 'arigatō',
    });
    await history.flush();
    expect(saved(ref.sessionId).entries).toEqual([
      {
        type: 'reply',
        english: 'Thanks',
        reply: 'ありがとう',
        register: 'polite',
        backTranslation: 'Thank you',
        reading: 'arigatō',
      },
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
