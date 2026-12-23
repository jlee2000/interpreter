import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EngineEvent, EngineStartOptions, LanguageConfig, ConversationRow } from '../../../src/contracts';
import { GeminiError } from '../../../src/contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../../src/config/languages';
import { createDemoServices, DEMO_KEY } from '../../../src/app/demo';
import { createDemoEngine } from '../../../src/app/demo/engine';
import { createDemoGemini, seededLatency } from '../../../src/app/demo/gemini';
import { createMemoryHistoryStore } from '../../../src/app/demo/stores';

const partner = PARTNER_LANGUAGES[0] as LanguageConfig;
const INTERVAL = 1000;

function startOptions(overrides: Partial<EngineStartOptions> = {}): EngineStartOptions {
  return { mode: 'two-way', direction: 'auto', home: HOME_LANGUAGE, partner, speechOutput: true, ...overrides };
}

function record(engine: ReturnType<typeof createDemoEngine>) {
  const events: EngineEvent[] = [];
  engine.onEvent((event) => events.push(event));
  return events;
}

const statuses = (events: EngineEvent[]) =>
  events.flatMap((event) => (event.type === 'status' ? [event.status] : []));
const rows = (events: EngineEvent[]) => events.flatMap((event) => (event.type === 'row' ? [event.row] : []));
const finalRows = (events: EngineEvent[]) => rows(events).filter((row) => row.final);

afterEach(() => {
  vi.useRealTimers();
});

describe('demo conversation engine', () => {
  it('emits starting then listening, then streams rows that alternate direction, and goes quiet after stop', async () => {
    vi.useFakeTimers();
    const engine = createDemoEngine('live', { rowIntervalMs: INTERVAL });
    const events = record(engine);
    expect(engine.kind).toBe('live');

    const started = engine.start(startOptions());
    expect(statuses(events)).toEqual(['starting']);
    await vi.advanceTimersByTimeAsync(INTERVAL / 5);
    await started;
    expect(statuses(events)).toEqual(['starting', 'listening']);

    await vi.advanceTimersByTimeAsync(INTERVAL * 4.5);
    const done = finalRows(events);
    expect(done.length).toBeGreaterThanOrEqual(4);

    // Every row streams in: partial events (final: false) first, then exactly one final event, last.
    const byId = new Map<string, ConversationRow[]>();
    for (const row of rows(events)) byId.set(row.id, [...(byId.get(row.id) ?? []), row]);
    for (const updates of byId.values()) {
      const finals = updates.filter((row) => row.final);
      expect(finals.length).toBeLessThanOrEqual(1);
      expect(updates.slice(0, -1).every((row) => !row.final)).toBe(true);
      if (finals.length === 1) {
        expect(updates.length).toBeGreaterThanOrEqual(3); // at least two partials, then the final
        expect(updates.at(-1)?.final).toBe(true);
      }
    }

    // Two-way: directions alternate, and each row is between the two languages of the pair.
    const sources = done.map((row) => row.sourceLanguage);
    for (let index = 1; index < sources.length; index += 1) expect(sources[index]).not.toBe(sources[index - 1]);
    for (const row of done) {
      expect([row.sourceLanguage, row.targetLanguage].sort()).toEqual([HOME_LANGUAGE.code, partner.code].sort());
      expect(row.original.length).toBeGreaterThan(0);
      expect(row.translation.length).toBeGreaterThan(0);
    }

    // Speech output is on: the engine reports speaking between rows, then listens again.
    const seen = statuses(events);
    expect(seen).toContain('speaking');
    expect(seen.lastIndexOf('listening')).toBeGreaterThan(seen.indexOf('speaking'));

    await engine.stop();
    expect(events.at(-1)).toEqual({ type: 'status', status: 'stopped' });
    expect(vi.getTimerCount()).toBe(0);

    const count = events.length;
    await vi.advanceTimersByTimeAsync(INTERVAL * 10);
    await engine.stop();
    expect(events.length).toBe(count);
  });

  it('plays its script once, then keeps listening with no timer left, still running', async () => {
    vi.useFakeTimers();
    const engine = createDemoEngine('live', { rowIntervalMs: INTERVAL });
    const events = record(engine);
    void engine.start(startOptions());
    await vi.advanceTimersByTimeAsync(INTERVAL * 20);
    const done = finalRows(events);
    expect(done.map((row) => row.original)).toHaveLength(6);
    expect(new Set(done.map((row) => row.id)).size).toBe(6);
    expect(statuses(events).at(-1)).toBe('listening');
    expect(vi.getTimerCount()).toBe(0);
    const count = events.length;
    await vi.advanceTimersByTimeAsync(INTERVAL * 20);
    expect(events.length).toBe(count);
    await engine.stop();
    expect(events.at(-1)).toEqual({ type: 'status', status: 'stopped' });
  });

  it('gives rows of different engines different ids without reading the clock', async () => {
    vi.useFakeTimers({ now: 0 });
    const ids = new Set<string>();
    for (const engine of [createDemoEngine('live', { rowIntervalMs: INTERVAL }), createDemoEngine('live', { rowIntervalMs: INTERVAL })]) {
      const events = record(engine);
      void engine.start(startOptions());
      await vi.advanceTimersByTimeAsync(INTERVAL * 2);
      await engine.stop();
      for (const row of rows(events)) ids.add(row.id);
    }
    expect(ids.size).toBe(4);
  });

  it('marks the open row final when stopped mid-row', async () => {
    vi.useFakeTimers();
    const engine = createDemoEngine('live', { rowIntervalMs: INTERVAL });
    const events = record(engine);
    void engine.start(startOptions());
    await vi.advanceTimersByTimeAsync(INTERVAL / 5 + INTERVAL / 2 + INTERVAL / 20);
    const open = rows(events).at(-1);
    expect(open?.final).toBe(false);

    await engine.stop();
    const closing = events.at(-2);
    expect(closing?.type).toBe('row');
    if (closing?.type === 'row') {
      expect(closing.row.id).toBe(open?.id);
      expect(closing.row.final).toBe(true);
    }
    expect(events.at(-1)).toEqual({ type: 'status', status: 'stopped' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('in Listen mode only translates partner to home', async () => {
    vi.useFakeTimers();
    const engine = createDemoEngine('live', { rowIntervalMs: INTERVAL });
    const events = record(engine);
    void engine.start(startOptions({ mode: 'listen', direction: 'auto' }));
    engine.setDirection('to-partner'); // ignored in Listen mode
    await vi.advanceTimersByTimeAsync(INTERVAL * 5);
    await engine.stop();
    const done = finalRows(events);
    expect(done.length).toBeGreaterThanOrEqual(4);
    for (const row of done) {
      expect(row.sourceLanguage).toBe(partner.code);
      expect(row.targetLanguage).toBe(HOME_LANGUAGE.code);
    }
  });

  it('follows a forced direction and the speech toggle', async () => {
    vi.useFakeTimers();
    const engine = createDemoEngine('live', { rowIntervalMs: INTERVAL });
    const events = record(engine);
    void engine.start(startOptions({ direction: 'to-home', speechOutput: false }));
    await vi.advanceTimersByTimeAsync(INTERVAL * 4);
    expect(statuses(events)).not.toContain('speaking');
    for (const row of finalRows(events)) expect(row.sourceLanguage).toBe(partner.code);

    engine.setDirection('to-partner');
    engine.setSpeechOutput(true);
    const before = finalRows(events).length;
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);
    const after = finalRows(events).slice(before);
    expect(after.length).toBeGreaterThanOrEqual(2);
    for (const row of after) expect(row.sourceLanguage).toBe(HOME_LANGUAGE.code);
    expect(statuses(events)).toContain('speaking');
    await engine.stop();
  });

  it('reports translating on the Standard kind', async () => {
    vi.useFakeTimers();
    const engine = createDemoEngine('standard', { rowIntervalMs: INTERVAL });
    const events = record(engine);
    void engine.start(startOptions());
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    await engine.stop();
    expect(engine.kind).toBe('standard');
    expect(statuses(events)).toContain('translating');
  });

  it('resolves start and stops cleanly when stopped before listening', async () => {
    vi.useFakeTimers();
    const engine = createDemoEngine('live', { rowIntervalMs: INTERVAL });
    const events = record(engine);
    const started = engine.start(startOptions());
    await engine.stop();
    await started;
    expect(statuses(events)).toEqual(['starting', 'stopped']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops delivering to a listener after it unsubscribes', async () => {
    vi.useFakeTimers();
    const engine = createDemoEngine('live', { rowIntervalMs: INTERVAL });
    const events: EngineEvent[] = [];
    const unsubscribe = engine.onEvent((event) => events.push(event));
    void engine.start(startOptions());
    unsubscribe();
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    expect(events).toEqual([{ type: 'status', status: 'starting' }]);
    await engine.stop();
  });
});

describe('demo Gemini service', () => {
  const gemini = createDemoGemini({ latency: () => 0 });
  const options = { partner };

  it('reads text and screenshots into a gist and five messages from both sides, one with a note', async () => {
    for (const result of [
      await gemini.readText('anything', options),
      await gemini.readScreenshots([{ mimeType: 'image/png', data: 'AAAA' }], options),
    ]) {
      expect(result.gist.length).toBeGreaterThan(10);
      expect(result.messages).toHaveLength(5);
      expect(new Set(result.messages.map((message) => message.speaker))).toEqual(new Set(['them', 'me']));
      for (const message of result.messages) {
        expect(message.original.length).toBeGreaterThan(0);
        expect(message.english.length).toBeGreaterThan(0);
      }
      expect(result.messages.filter((message) => message.note).length).toBe(1);
    }
  });

  it('writes a reply per register, two alternatives that differ from it, a back-translation and a reading', async () => {
    const polite = await gemini.writeReply('Thanks', { ...options, register: 'polite' });
    const casual = await gemini.writeReply('Thanks', { ...options, register: 'casual' });
    const formal = await gemini.writeReply('Thanks', { ...options, register: 'formal' });
    expect(new Set([polite, casual, formal]).size).toBe(3);

    const alternatives = await gemini.replyAlternatives('Thanks', polite, { ...options, register: 'polite' });
    expect(alternatives).toHaveLength(2);
    expect(alternatives).not.toContain(polite);
    expect(new Set(alternatives).size).toBe(2);

    expect((await gemini.backTranslate(polite, options)).length).toBeGreaterThan(0);
    expect(await gemini.reading(polite, options)).toMatch(/^[A-Za-zāīūēō0-9 .,!?'~-]+$/);
    expect((await gemini.reading('unseen text', options)).length).toBeGreaterThan(0);
    expect(await gemini.reading(polite, { partner: { ...partner, reading: null } })).toBe('');
  });

  it('explains a message with a six-item gloss', async () => {
    const items = await gemini.explain('text', options);
    expect(items).toHaveLength(6);
    for (const item of items) {
      expect(item.surface.length).toBeGreaterThan(0);
      expect(item.meaning.length).toBeGreaterThan(0);
    }
  });

  it('accepts any key and translates an utterance in the requested direction', async () => {
    await expect(gemini.testKey()).resolves.toBeUndefined();
    const toHome = await gemini.translateUtterance(new Uint8Array(44), { ...options, direction: 'to-home', withReading: true });
    expect(toHome).toMatchObject({ isSpeech: true, detectedLanguage: partner.code });
    expect(toHome.transcript.length).toBeGreaterThan(0);
    expect(toHome.translation.length).toBeGreaterThan(0);
    expect(toHome.reading?.length).toBeGreaterThan(0);
    const toPartner = await gemini.translateUtterance(new Uint8Array(44), { ...options, direction: 'to-partner' });
    expect(toPartner.detectedLanguage).toBe(HOME_LANGUAGE.code);
  });

  it('returns fresh copies, so a caller cannot change the canned data', async () => {
    const first = await gemini.readText('x', options);
    first.messages.length = 0;
    const second = await gemini.readText('x', options);
    expect(second.messages).toHaveLength(5);
  });

  it('rejects with aborted when the signal fires', async () => {
    const slow = createDemoGemini({ latency: () => 1000 });
    const before = new AbortController();
    before.abort();
    await expect(slow.readText('x', { ...options, signal: before.signal })).rejects.toMatchObject({ kind: 'aborted' });

    const during = new AbortController();
    const pending = slow.explain('x', { ...options, signal: during.signal });
    during.abort();
    await expect(pending).rejects.toBeInstanceOf(GeminiError);
  });

  it('answers in 300 to 600 ms by default, in a sequence that repeats on every load', () => {
    const first = seededLatency();
    const second = seededLatency();
    const run = Array.from({ length: 200 }, () => first());
    expect(Array.from({ length: 200 }, () => second())).toEqual(run);
    for (const ms of run) {
      expect(ms).toBeGreaterThanOrEqual(300);
      expect(ms).toBeLessThanOrEqual(600);
    }
    expect(new Set(run).size).toBeGreaterThan(50); // still varied, so it looks like a network
  });
});

describe('demo services', () => {
  it('satisfy the container contract with in-memory stores and the demo key', async () => {
    const services = createDemoServices({ latency: () => 0, now: Date.UTC(2026, 11, 22, 12) });
    expect(services.demo).toBe(true);
    expect(services.keyStore.get()).toBe(DEMO_KEY);
    expect(services.home).toBe(HOME_LANGUAGE);
    expect(services.partners).toBe(PARTNER_LANGUAGES);
    expect(services.partner().code).toBe(partner.code);
    expect(services.models.liveTranslate).toBeTypeOf('string');
    expect(services.createEngine('live').kind).toBe('live');
    expect(services.createEngine('standard').kind).toBe('standard');
    await expect(services.gemini().testKey()).resolves.toBeUndefined();
  });

  it('keep settings stable between changes and notify subscribers', () => {
    const { settings, partner: current } = createDemoServices();
    const seen: string[] = [];
    settings.subscribe((next) => seen.push(next.partnerLanguage));
    const before = settings.get();
    expect(settings.get()).toBe(before);
    settings.set({ partnerLanguage: 'ko' });
    expect(settings.get()).not.toBe(before);
    expect(settings.get().register).toBe(before.register);
    expect(current().code).toBe('ko');
    expect(seen).toEqual(['ko']);
  });

  it('throw no-key from gemini() and createEngine() once the key is cleared', () => {
    const services = createDemoServices();
    const keys: (string | null)[] = [];
    services.keyStore.subscribe((key) => keys.push(key));
    services.keyStore.clear();
    expect(keys).toEqual([null]);
    expect(() => services.gemini()).toThrow(GeminiError);
    expect(() => services.createEngine('live')).toThrow(GeminiError);
    try {
      services.createEngine('live');
    } catch (error) {
      expect((error as GeminiError).kind).toBe('no-key');
    }
    services.keyStore.set('demo');
    expect(() => services.gemini()).not.toThrow();
  });

  it('seed history on whole minutes before the clock, so the list reads the same for the same clock', async () => {
    const at = Date.UTC(2027, 0, 15, 10, 30, 0);
    const a = await createDemoServices({ now: at }).history.list();
    const b = await createDemoServices({ now: at + 25_000 }).history.list();
    expect(b).toEqual(a);
    expect(a.map((summary) => (at - summary.startedAt) / 60_000)).toEqual([120, 27 * 60, (3 * 24 + 5) * 60]);
  });

  it('seed history with three sessions: six rows, a Read with a reply, and a short conversation', async () => {
    const { history } = createDemoServices({ now: Date.UTC(2026, 11, 22, 12) });
    const list = await history.list();
    expect(list).toHaveLength(3);
    for (let index = 1; index < list.length; index += 1) {
      expect(list[index - 1]?.startedAt).toBeGreaterThan(list[index]?.startedAt ?? Infinity);
    }

    const [talk, text, short] = await Promise.all(list.map((summary) => history.get(summary.id)));
    expect(talk?.kind).toBe('conversation');
    expect(talk?.entries.filter((entry) => entry.type === 'row')).toHaveLength(6);
    expect(text?.kind).toBe('text');
    expect(text?.entries.map((entry) => entry.type)).toEqual(['read', 'reply']);
    const read = text?.entries[0];
    expect(read?.type === 'read' ? read.result.messages.length : 0).toBe(5);
    expect(short?.kind).toBe('conversation');
    expect(short?.entries.length).toBeGreaterThan(0);
    expect(short?.entries.length).toBeLessThan(4);
    for (const summary of list) {
      expect(summary.title.length).toBeGreaterThan(0);
      expect(summary.entryCount).toBe((await history.get(summary.id))?.entries.length);
    }
  });
});

describe('in-memory history store', () => {
  it('puts, gets copies, deletes, clears and notifies', async () => {
    const store = createMemoryHistoryStore();
    const changes = vi.fn();
    store.subscribe(changes);
    await store.put({
      id: 'a',
      kind: 'text',
      startedAt: 1,
      updatedAt: 1,
      partnerLanguage: partner.code,
      title: 'one',
      entries: [],
    });
    await store.put({
      id: 'b',
      kind: 'text',
      startedAt: 2,
      updatedAt: 2,
      partnerLanguage: partner.code,
      title: 'two',
      entries: [],
    });
    expect((await store.list()).map((summary) => summary.id)).toEqual(['b', 'a']);
    const copy = await store.get('a');
    if (copy) copy.title = 'changed';
    expect((await store.get('a'))?.title).toBe('one');
    await store.delete('a');
    expect(await store.get('a')).toBeUndefined();
    await store.clear();
    expect(await store.list()).toEqual([]);
    expect(changes).toHaveBeenCalledTimes(4);
  });
});
