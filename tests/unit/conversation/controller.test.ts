// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EngineChoice, EngineStartOptions, LanguageConfig } from '../../../src/contracts';
import { HOME_LANGUAGE, partnerByCode } from '../../../src/config/languages';
import { GEMINI_ERROR_TEXT } from '../../../src/core/messages';
import {
  createConversationController,
  type ConversationController,
  type ConversationControllerOptions,
} from '../../../src/features/conversation/controller';
import { createFakeServices, FakeEngine, settle, type FakeServices, type FakeServicesOptions } from './fakes';

const JAPANESE = partnerByCode('ja');

function setup(options: FakeServicesOptions = {}, controllerOptions: ConversationControllerOptions = {}) {
  const fake = createFakeServices(options);
  const controller = createConversationController(fake.services, { isOnline: () => true, ...controllerOptions });
  return { fake, controller, state: () => controller.getSnapshot() };
}

function rowsOf(controller: ConversationController) {
  return controller.getSnapshot().rows;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The originals of every session in the fake store, one array per session, oldest first. */
async function originalsInStore(fake: FakeServices): Promise<string[][]> {
  const sessions = await Promise.all((await fake.history.list()).map((summary) => fake.history.get(summary.id)));
  return sessions.map((session) =>
    (session?.entries ?? []).map((entry) => (entry.type === 'row' ? entry.row.original : entry.type)),
  );
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('start', () => {
  it('calls createEngine and engine.start synchronously, before start() returns its promise', async () => {
    const { fake, controller, state } = setup();
    let release: () => void = () => undefined;
    fake.setup.live = (engine) => {
      engine.startResult = new Promise((resolve) => {
        release = resolve;
      });
    };

    const pending = controller.start();

    expect(fake.createEngine).toHaveBeenCalledTimes(1);
    expect(fake.engine(0).count('start')).toBe(1);
    expect(state().running).toBe(true);
    expect(state().status).toBe('starting');

    release();
    await pending;
    expect(state().status).toBe('listening');
  });

  it('passes mode, direction, both languages and speech output to the engine', () => {
    const { fake, controller } = setup({ settings: { speechOutput: true } });
    controller.setDirection('to-partner');
    void controller.start();
    const options = fake.engine(0).startOptions as EngineStartOptions;
    expect(options).toEqual({
      mode: 'two-way',
      direction: 'to-partner',
      home: HOME_LANGUAGE,
      partner: JAPANESE,
      speechOutput: true,
    });
  });

  it.each<[EngineChoice, 'live' | 'standard']>([
    ['auto', 'live'],
    ['live', 'live'],
    ['standard', 'standard'],
  ])('setting %s starts the %s engine', (choice, kind) => {
    const { fake, controller, state } = setup({ settings: { engine: choice } });
    void controller.start();
    expect(fake.createEngine).toHaveBeenCalledWith(kind);
    expect(state().engineKind).toBe(kind);
  });

  it('does nothing when already running', () => {
    const { fake, controller } = setup();
    void controller.start();
    void controller.start();
    expect(fake.createEngine).toHaveBeenCalledTimes(1);
  });

  it('refuses to start offline and shows the offline message', () => {
    const { fake, controller, state } = setup({}, { isOnline: () => false });
    void controller.start();
    expect(fake.createEngine).not.toHaveBeenCalled();
    expect(state().running).toBe(false);
    expect(state().error).toMatchObject({ kind: 'gemini', geminiError: 'offline', message: GEMINI_ERROR_TEXT.offline });
  });

  it('uses navigator.onLine by default', () => {
    const fake = createFakeServices();
    const controller = createConversationController(fake.services);
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    void controller.start();
    expect(fake.createEngine).not.toHaveBeenCalled();
    expect(controller.getSnapshot().error?.geminiError).toBe('offline');
    spy.mockRestore();
  });

  it('shows the no-key state, not an error, when no key is stored', () => {
    const { fake, controller, state } = setup({ key: null });
    void controller.start();
    expect(fake.createEngine).toHaveBeenCalledTimes(1);
    expect(state().running).toBe(false);
    expect(state().error).toBeNull();
    expect(state().needsKey).toBe(true);
  });

  it('shows other createEngine failures as an error', () => {
    const { fake, controller, state } = setup();
    fake.createEngine.mockImplementationOnce(() => {
      throw new Error('boom');
    });
    void controller.start();
    expect(state().running).toBe(false);
    expect(state().error?.kind).toBe('unknown');
  });

  it('treats a rejected engine.start as an error event', async () => {
    const { fake, controller, state } = setup({ settings: { engine: 'standard' } });
    fake.setup.standard = (engine) => {
      engine.startResult = Promise.reject(new Error('contract broken'));
    };
    await controller.start();
    expect(state().running).toBe(false);
    expect(state().error?.kind).toBe('unknown');
    expect(fake.engine(0).count('stop')).toBe(1);
  });

  it('clears the previous error, notice and fallback flag on a new start', async () => {
    const { fake, controller, state } = setup({ settings: { engine: 'standard' } });
    void controller.start();
    fake.engine(0).fail('gemini', 'Quota gone', { geminiError: 'quota' });
    expect(state().error).not.toBeNull();
    void controller.start();
    expect(state().error).toBeNull();
    expect(state().running).toBe(true);
  });
});

describe('automatic fallback', () => {
  it('falls back to Standard when Live is unavailable during start', async () => {
    const { fake, controller, state } = setup({ settings: { engine: 'auto' } });
    fake.setup.live = (engine) => {
      engine.onStart = (self) => self.fail('live-unavailable', 'Live model not available');
    };

    void controller.start();
    await settle(20);

    expect(fake.engines.map((engine) => engine.kind)).toEqual(['live', 'standard']);
    const live = fake.engine(0);
    const standard = fake.engine(1);
    expect(live.count('stop')).toBe(1);
    expect(standard.count('start')).toBe(1);
    expect(standard.startOptions).toEqual(live.startOptions);
    expect(state()).toMatchObject({ running: true, engineKind: 'standard', fellBack: true, error: null });
  });

  it('falls back mid-conversation and keeps the rows on screen', async () => {
    const { fake, controller, state } = setup({ settings: { engine: 'auto' } });
    void controller.start();
    const live = fake.engine(0);
    live.status('listening');
    live.row({ original: 'first', translation: '一番目' });
    live.row({ original: 'second', translation: '二番目', final: false });

    live.fail('live-unavailable', 'Three reconnects failed');
    await settle(20);

    const standard = fake.engine(1);
    expect(standard.kind).toBe('standard');
    expect(state().fellBack).toBe(true);
    expect(rowsOf(controller).map((row) => row.original)).toEqual(['first', 'second']);
    // The Live engine is gone, so its open row is final now.
    expect(rowsOf(controller).every((row) => row.final)).toBe(true);

    standard.row({ original: 'third', translation: '三番目' });
    expect(rowsOf(controller).map((row) => row.original)).toEqual(['first', 'second', 'third']);
  });

  it('starts the fallback engine with direction and speech changes made while running', async () => {
    const { fake, controller } = setup({ settings: { engine: 'auto', speechOutput: true } });
    void controller.start();
    controller.setDirection('to-home');
    controller.setSpeechOutput(false);
    fake.engine(0).fail('live-unavailable');
    await settle(20);
    expect(fake.engine(1).startOptions).toMatchObject({ direction: 'to-home', speechOutput: false });
  });

  it('falls back only once per start, and shows the Standard error if Standard fails', async () => {
    const { fake, controller, state } = setup({ settings: { engine: 'auto' } });
    void controller.start();
    fake.engine(0).fail('live-unavailable');
    await settle(20);
    const standard = fake.engine(1);

    standard.fail('live-unavailable', 'Odd error from Standard');
    await settle(20);
    expect(fake.engines).toHaveLength(2);
    expect(state().running).toBe(false);
    expect(state().error?.message).toBe('Odd error from Standard');
    expect(state().fellBack).toBe(true);
    expect(standard.count('stop')).toBe(1);
  });

  it('never falls back twice in one start, even if the fallback engine reports live-unavailable', async () => {
    const { fake, controller, state } = setup({ settings: { engine: 'auto' } });
    // A misconfigured container that always hands back a Live engine must not loop.
    fake.createEngine.mockImplementation(() => {
      const engine = new FakeEngine('live');
      fake.engines.push(engine);
      return engine;
    });
    void controller.start();
    fake.engine(0).fail('live-unavailable');
    await settle(20);
    expect(fake.engines).toHaveLength(2);
    fake.engine(1).fail('live-unavailable', 'Second Live failure');
    await settle(20);
    expect(fake.engines).toHaveLength(2);
    expect(state().running).toBe(false);
    expect(state().error?.message).toBe('Second Live failure');
  });

  it('shows a Standard failure after fallback as an error', async () => {
    const { fake, controller, state } = setup({ settings: { engine: 'auto' } });
    void controller.start();
    fake.engine(0).fail('live-unavailable');
    await settle(20);
    fake.engine(1).fail('mic', 'Microphone refused', { micError: 'permission-denied' });
    expect(state()).toMatchObject({ running: false, fellBack: true });
    expect(state().error).toMatchObject({ kind: 'mic', micError: 'permission-denied' });
  });

  it('tries Live again on the next start', async () => {
    const { fake, controller, state } = setup({ settings: { engine: 'auto' } });
    void controller.start();
    fake.engine(0).fail('live-unavailable');
    await settle(20);
    await controller.stop();

    void controller.start();
    expect(fake.last().kind).toBe('live');
    expect(state().fellBack).toBe(false);
    fake.last().fail('live-unavailable');
    await settle(20);
    expect(fake.last().kind).toBe('standard');
    expect(state().fellBack).toBe(true);
  });

  it('does not fall back when the setting is live: the error is shown', async () => {
    const { fake, controller, state } = setup({ settings: { engine: 'live' } });
    void controller.start();
    fake.engine(0).fail('live-unavailable', 'Live model not available');
    await settle(20);
    expect(fake.engines).toHaveLength(1);
    expect(state()).toMatchObject({ running: false, fellBack: false });
    expect(state().error).toMatchObject({ kind: 'live-unavailable', message: 'Live model not available' });
    expect(fake.engine(0).count('stop')).toBe(1);
  });

  it('does not start Standard when the user stops during the fallback', async () => {
    const { fake, controller, state } = setup({ settings: { engine: 'auto' } });
    void controller.start();
    fake.engine(0).fail('live-unavailable');
    await controller.stop();
    await settle(20);
    expect(fake.engines).toHaveLength(1);
    expect(state().running).toBe(false);
  });

  it('ignores late events from the dropped Live engine', async () => {
    const { fake, controller, state } = setup({ settings: { engine: 'auto' } });
    void controller.start();
    const live = fake.engine(0);
    live.row({ original: 'kept' });
    live.fail('live-unavailable');
    await settle(20);
    fake.engine(1).status('listening');

    live.emitLate({ type: 'row', row: { ...rowsOf(controller)[0]!, original: 'changed late' } });
    live.emitLate({ type: 'row', row: { ...rowsOf(controller)[0]!, id: 'late-new' } });
    live.emitLate({ type: 'status', status: 'reconnecting' });
    live.emitLate({ type: 'error', error: { kind: 'unknown', message: 'late failure' } });
    live.emitLate({ type: 'notice', message: 'late notice' });

    expect(rowsOf(controller).map((row) => row.original)).toEqual(['kept']);
    expect(state()).toMatchObject({ running: true, status: 'listening', error: null, notice: null });
    expect(fake.engine(1).count('stop')).toBe(0);
  });
});

describe('events', () => {
  it('updates the status', () => {
    const { fake, controller, state } = setup();
    void controller.start();
    for (const status of ['listening', 'translating', 'speaking', 'reconnecting'] as const) {
      fake.engine(0).status(status);
      expect(state().status).toBe(status);
    }
  });

  it('upserts rows by id, keeping the order of first appearance', () => {
    const { fake, controller } = setup();
    void controller.start();
    const engine = fake.engine(0);
    engine.row({ id: 'a', original: 'a1', final: false });
    engine.row({ id: 'b', original: 'b1', final: false });
    engine.row({ id: 'a', original: 'a2', translation: 'エー', final: true });
    expect(rowsOf(controller).map((row) => [row.id, row.original, row.final])).toEqual([
      ['a', 'a2', true],
      ['b', 'b1', false],
    ]);
  });

  it('orders rows by when they began: a late row with an earlier at lands in its place', () => {
    const { fake, controller } = setup();
    void controller.start();
    const engine = fake.engine(0);
    engine.row({ id: 'a', at: 1000, original: 'first' });
    engine.row({ id: 'c', at: 3000, original: 'third' });
    engine.row({ id: 'b', at: 2000, original: 'second, from a lagging session' });
    engine.row({ id: 'z', at: 500, original: 'earliest' });
    expect(rowsOf(controller).map((row) => row.id)).toEqual(['z', 'a', 'b', 'c']);
  });

  it('keeps arrival order for rows with the same at', () => {
    const { fake, controller } = setup();
    void controller.start();
    const engine = fake.engine(0);
    engine.row({ id: 'x', at: 1000 });
    engine.row({ id: 'late', at: 2000 });
    engine.row({ id: 'y', at: 1000 });
    engine.row({ id: 'w', at: 1000 });
    expect(rowsOf(controller).map((row) => row.id)).toEqual(['x', 'y', 'w', 'late']);
  });

  it('does not move a row on update unless its at changed', () => {
    const { fake, controller } = setup();
    void controller.start();
    const engine = fake.engine(0);
    engine.row({ id: 'a', at: 1000, original: 'a', final: false });
    engine.row({ id: 'b', at: 1000, original: 'b', final: false });
    engine.row({ id: 'c', at: 2000, original: 'c', final: false });

    engine.row({ id: 'a', at: 1000, original: 'a grows', final: true });
    engine.row({ id: 'b', at: 1000, original: 'b grows', final: true });
    expect(rowsOf(controller).map((row) => row.original)).toEqual(['a grows', 'b grows', 'c']);

    // A corrected start time moves the row; equal times still follow arrival order.
    engine.row({ id: 'a', at: 2000, original: 'a moved' });
    expect(rowsOf(controller).map((row) => row.id)).toEqual(['b', 'a', 'c']);
    engine.row({ id: 'c', at: 500, original: 'c moved' });
    expect(rowsOf(controller).map((row) => row.id)).toEqual(['c', 'b', 'a']);
  });

  it('keeps order across a stop and a new start, and finalising on stop does not reorder', async () => {
    const { fake, controller } = setup();
    void controller.start();
    fake.engine(0).row({ id: 'p', at: 1000, final: false });
    fake.engine(0).row({ id: 'q', at: 900, final: false });
    await controller.stop();
    expect(rowsOf(controller).map((row) => [row.id, row.final])).toEqual([
      ['q', true],
      ['p', true],
    ]);
    void controller.start();
    fake.engine(1).row({ id: 'r', at: 5000 });
    expect(rowsOf(controller).map((row) => row.id)).toEqual(['q', 'p', 'r']);
  });

  it('keeps rows from a new start apart from earlier rows with the same engine ids', async () => {
    const { fake, controller } = setup();
    void controller.start();
    fake.engine(0).row({ id: 'x', original: 'first run' });
    await controller.stop();
    void controller.start();
    fake.engine(1).row({ id: 'x', original: 'second run' });
    const rows = rowsOf(controller);
    expect(rows.map((row) => row.original)).toEqual(['first run', 'second run']);
    expect(new Set(rows.map((row) => row.id)).size).toBe(2);
  });

  it('keeps a snapshot stable until something changes', () => {
    const { fake, controller } = setup();
    const before = controller.getSnapshot();
    expect(controller.getSnapshot()).toBe(before);
    void controller.start();
    const running = controller.getSnapshot();
    expect(running).not.toBe(before);
    expect(controller.getSnapshot()).toBe(running);
    fake.engine(0).row();
    expect(controller.getSnapshot()).not.toBe(running);
  });

  it('stops on an error event: engine stopped and dropped, rows kept, message shown', () => {
    const { fake, controller, state } = setup({ settings: { engine: 'standard' } });
    void controller.start();
    const engine = fake.engine(0);
    engine.row({ original: 'stays' });
    engine.row({ original: 'open', final: false });
    engine.fail('gemini', 'Gemini rejected this API key.', { geminiError: 'bad-key' });

    expect(state()).toMatchObject({ running: false, status: 'idle', engineKind: null });
    expect(state().error).toMatchObject({ kind: 'gemini', message: 'Gemini rejected this API key.' });
    expect(rowsOf(controller).map((row) => [row.original, row.final])).toEqual([
      ['stays', true],
      ['open', true],
    ]);
    expect(engine.count('stop')).toBe(1);

    engine.emitLate({ type: 'row', row: { ...rowsOf(controller)[0]!, original: 'late' } });
    expect(rowsOf(controller)[0]?.original).toBe('stays');
  });

  it('shows a notice that expires on its own and can be dismissed', () => {
    vi.useFakeTimers();
    const { fake, controller, state } = setup({}, { noticeMs: 5000 });
    void controller.start();
    fake.engine(0).emit({ type: 'notice', message: 'Reconnected' });
    expect(state().notice).toBe('Reconnected');
    vi.advanceTimersByTime(5000);
    expect(state().notice).toBeNull();

    fake.engine(0).emit({ type: 'notice', message: 'One utterance failed' });
    controller.dismissNotice();
    expect(state().notice).toBeNull();
    expect(state().running).toBe(true);
  });

  it('dismisses an error', () => {
    const { controller, state } = setup({}, { isOnline: () => false });
    void controller.start();
    expect(state().error).not.toBeNull();
    controller.dismissError();
    expect(state().error).toBeNull();
  });
});

describe('stop', () => {
  it('stops the engine, marks open rows final and returns to idle', async () => {
    const { fake, controller, state } = setup();
    void controller.start();
    const engine = fake.engine(0);
    engine.status('listening');
    engine.row({ original: 'streaming', final: false });
    await controller.stop();
    expect(engine.count('stop')).toBe(1);
    expect(state()).toMatchObject({ running: false, status: 'idle', engineKind: null });
    expect(rowsOf(controller)[0]?.final).toBe(true);
  });

  it('ignores late events from a stopped engine', async () => {
    const { fake, controller, state } = setup();
    void controller.start();
    const engine = fake.engine(0);
    engine.row({ id: 'a', original: 'before stop' });
    await controller.stop();

    engine.emitLate({ type: 'row', row: { ...rowsOf(controller)[0]!, original: 'after stop' } });
    engine.emitLate({ type: 'row', row: { ...rowsOf(controller)[0]!, id: 'b' } });
    engine.emitLate({ type: 'status', status: 'listening' });
    engine.emitLate({ type: 'error', error: { kind: 'unknown', message: 'late' } });
    engine.emitLate({ type: 'notice', message: 'late' });

    expect(rowsOf(controller).map((row) => row.original)).toEqual(['before stop']);
    expect(state()).toMatchObject({ running: false, status: 'idle', error: null, notice: null });
  });

  it('is safe to call when nothing runs', async () => {
    const { controller, state } = setup();
    await controller.stop();
    expect(state().running).toBe(false);
  });

  it('stops on pagehide once attached, and the cleanup stops too', async () => {
    const { fake, controller, state } = setup();
    const detach = controller.attach();
    void controller.start();
    window.dispatchEvent(new Event('pagehide'));
    expect(state().running).toBe(false);
    expect(fake.engine(0).count('stop')).toBe(1);

    void controller.start();
    detach();
    expect(state().running).toBe(false);
    expect(fake.engine(1).count('stop')).toBe(1);

    void controller.start();
    window.dispatchEvent(new Event('pagehide'));
    expect(state().running).toBe(true); // detached: no longer listening to the page
  });
});

describe('mode, direction and speech', () => {
  it('listen mode forces to-home and turns speech off each time it is selected', () => {
    const { controller, state } = setup({ settings: { speechOutput: true } });
    expect(state()).toMatchObject({ mode: 'two-way', direction: 'auto', speechOutput: true });

    controller.setDirection('to-partner');
    controller.setMode('listen');
    expect(state()).toMatchObject({ mode: 'listen', direction: 'to-home', speechOutput: false });

    controller.setSpeechOutput(true);
    controller.setDirection('to-partner');
    expect(state()).toMatchObject({ direction: 'to-home', speechOutput: true });

    controller.setMode('two-way');
    expect(state()).toMatchObject({ mode: 'two-way', direction: 'to-partner', speechOutput: true });

    controller.setMode('listen');
    expect(state().speechOutput).toBe(false);
  });

  it('two-way speech output starts from the setting', () => {
    const { controller, state } = setup({ settings: { speechOutput: false } });
    expect(state().speechOutput).toBe(false);
    controller.setMode('listen');
    controller.setMode('two-way');
    expect(state().speechOutput).toBe(false);
  });

  it('starts a listen session with to-home and speech off', () => {
    const { fake, controller } = setup({ settings: { speechOutput: true } });
    controller.setMode('listen');
    void controller.start();
    expect(fake.engine(0).startOptions).toMatchObject({ mode: 'listen', direction: 'to-home', speechOutput: false });
  });

  it('changes mode only while stopped', () => {
    const { controller, state } = setup();
    void controller.start();
    controller.setMode('listen');
    expect(state().mode).toBe('two-way');
  });

  it('forwards direction, speech and end turn to a running engine', () => {
    const { fake, controller, state } = setup({ settings: { engine: 'standard', speechOutput: true } });
    void controller.start();
    const engine = fake.engine(0);
    controller.setDirection('to-home');
    controller.setSpeechOutput(false);
    controller.endTurn();
    expect(engine.argsOf('setDirection')).toEqual([['to-home']]);
    expect(engine.argsOf('setSpeechOutput')).toEqual([[false]]);
    expect(engine.count('endTurn')).toBe(1);
    expect(state()).toMatchObject({ direction: 'to-home', speechOutput: false });
  });

  it('keeps direction and speech changes made while stopped for the next start', () => {
    const { fake, controller } = setup({ settings: { speechOutput: true } });
    controller.setDirection('to-home');
    controller.setSpeechOutput(false);
    void controller.start();
    expect(fake.engine(0).startOptions).toMatchObject({ direction: 'to-home', speechOutput: false });
    expect(fake.engine(0).count('setDirection')).toBe(0);
  });

  it('follows the speech setting and the partner language while stopped', () => {
    const { fake, controller, state } = setup({ settings: { speechOutput: true } });
    const detach = controller.attach();
    fake.settings.set({ speechOutput: false });
    expect(state().speechOutput).toBe(false);
    fake.settings.set({ partnerLanguage: 'ko' });
    expect(state().partner.code).toBe('ko');
    detach();
  });

  it('keeps the partner of a running conversation when the setting changes', () => {
    const { fake, controller, state } = setup();
    const detach = controller.attach();
    void controller.start();
    fake.settings.set({ partnerLanguage: 'ko' });
    expect(state().partner.code).toBe('ja');
    void controller.stop();
    expect(state().partner.code).toBe('ko');
    detach();
  });
});

describe('readings', () => {
  it('fetches a reading once per final row, in the background, for the partner-language side', async () => {
    const { fake, controller } = setup({ settings: { showReadings: true } });
    void controller.start();
    const engine = fake.engine(0);

    engine.row({ id: 'a', original: 'good morning', translation: 'おはよう', final: false });
    expect(fake.gemini.reading).not.toHaveBeenCalled();

    engine.row({ id: 'a', original: 'good morning', translation: 'おはようございます', final: true });
    expect(fake.gemini.reading).toHaveBeenCalledTimes(1);
    expect(fake.gemini.reading).toHaveBeenCalledWith('おはようございます', { partner: JAPANESE });

    engine.row({ id: 'b', sourceLanguage: 'ja', targetLanguage: 'en', original: 'ありがとう', translation: 'thanks' });
    expect(fake.gemini.reading).toHaveBeenLastCalledWith('ありがとう', { partner: JAPANESE });

    await settle();
    expect(rowsOf(controller).map((row) => row.reading)).toEqual(['romaji(おはようございます)', 'romaji(ありがとう)']);

    // The same final row again: no second fetch, the reading is kept.
    engine.row({ id: 'a', original: 'good morning', translation: 'おはようございます', final: true });
    await settle();
    expect(fake.gemini.reading).toHaveBeenCalledTimes(2);
    expect(rowsOf(controller)[0]?.reading).toBe('romaji(おはようございます)');
  });

  it('never delays the row while the reading is pending', () => {
    const { fake, controller } = setup({ settings: { showReadings: true } });
    fake.gemini.reading.mockImplementation(() => new Promise<string>(() => undefined));
    void controller.start();
    fake.engine(0).row({ original: 'hi', translation: 'やあ' });
    expect(rowsOf(controller)).toHaveLength(1);
    expect(rowsOf(controller)[0]?.translation).toBe('やあ');
    expect(rowsOf(controller)[0]?.reading).toBeUndefined();
  });

  it('ignores a failed reading and does not retry the same row text', async () => {
    const { fake, controller, state } = setup({ settings: { showReadings: true } });
    fake.gemini.reading.mockRejectedValue(new Error('network down'));
    void controller.start();
    const engine = fake.engine(0);
    engine.row({ id: 'a', translation: 'すみません' });
    await settle();
    engine.row({ id: 'a', translation: 'すみません' });
    await settle();
    expect(fake.gemini.reading).toHaveBeenCalledTimes(1);
    expect(rowsOf(controller)[0]?.reading).toBeUndefined();
    expect(state()).toMatchObject({ running: true, error: null });
  });

  it('fetches again when a final row text changes, and drops the stale reading', async () => {
    const { fake, controller } = setup({ settings: { showReadings: true } });
    void controller.start();
    const engine = fake.engine(0);
    engine.row({ id: 'a', translation: 'いち' });
    await settle();
    expect(rowsOf(controller)[0]?.reading).toBe('romaji(いち)');
    engine.row({ id: 'a', translation: 'に' });
    expect(rowsOf(controller)[0]?.reading).toBeUndefined();
    await settle();
    expect(fake.gemini.reading).toHaveBeenCalledTimes(2);
    expect(rowsOf(controller)[0]?.reading).toBe('romaji(に)');
  });

  it('does not fetch when readings are off, the partner has no reading, or the engine sent one', async () => {
    const off = setup({ settings: { showReadings: false } });
    void off.controller.start();
    off.fake.engine(0).row();
    expect(off.fake.gemini.reading).not.toHaveBeenCalled();

    const latinPartner: LanguageConfig = { ...JAPANESE, reading: null };
    const latin = setup({ settings: { showReadings: true }, partner: latinPartner });
    void latin.controller.start();
    latin.fake.engine(0).row();
    expect(latin.fake.gemini.reading).not.toHaveBeenCalled();

    const supplied = setup({ settings: { showReadings: true } });
    void supplied.controller.start();
    supplied.fake.engine(0).row({ reading: 'konnichiwa' });
    await settle();
    expect(supplied.fake.gemini.reading).not.toHaveBeenCalled();
    expect(rowsOf(supplied.controller)[0]?.reading).toBe('konnichiwa');
  });

  it('fetches readings for rows finalised by stop', async () => {
    const { fake, controller } = setup({ settings: { showReadings: true } });
    void controller.start();
    fake.engine(0).row({ translation: 'またね', final: false });
    await controller.stop();
    expect(fake.gemini.reading).toHaveBeenCalledWith('またね', { partner: JAPANESE });
  });

  it('ignores a reading that arrives after the rows were cleared', async () => {
    const { fake, controller } = setup({ settings: { showReadings: true } });
    void controller.start();
    fake.engine(0).row();
    await controller.stop();
    controller.clear();
    await settle();
    expect(rowsOf(controller)).toEqual([]);
  });
});

describe('history', () => {
  it('creates the session lazily when the first row becomes final, and saves it debounced', async () => {
    vi.useFakeTimers();
    const { fake, controller } = setup({ settings: { engine: 'standard' } }, { historyDelayMs: 1000 });
    void controller.start();
    const engine = fake.engine(0);

    engine.row({ id: 'a', original: 'Where is the station?', final: false });
    await vi.advanceTimersByTimeAsync(2000);
    expect(fake.history.put).not.toHaveBeenCalled();

    engine.row({ id: 'a', original: 'Where is the station?', translation: '駅はどこですか', final: true });
    engine.row({ id: 'b', original: 'Thank you', translation: 'ありがとう' });
    await vi.advanceTimersByTimeAsync(999);
    expect(fake.history.put).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.history.put).toHaveBeenCalledTimes(1);

    const session = fake.history.puts[0]!;
    expect(session).toMatchObject({
      kind: 'conversation',
      mode: 'two-way',
      engine: 'standard',
      partnerLanguage: 'ja',
      title: 'Where is the station?',
    });
    expect(session.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(session.entries.map((entry) => entry.type === 'row' && entry.row.original)).toEqual([
      'Where is the station?',
      'Thank you',
    ]);

    engine.row({ id: 'c', original: 'Bye', translation: 'じゃあね' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.history.puts).toHaveLength(2);
    expect(fake.history.puts[1]?.id).toBe(session.id);
    expect(fake.history.puts[1]?.entries).toHaveLength(3);
  });

  it('saves again on stop, without waiting for the debounce', async () => {
    vi.useFakeTimers();
    const { fake, controller } = setup({ settings: { engine: 'live' } }, { historyDelayMs: 1000 });
    void controller.start();
    fake.engine(0).row({ original: 'open row', final: false });
    await controller.stop();
    expect(fake.history.puts).toHaveLength(1);
    expect(fake.history.puts[0]?.entries).toHaveLength(1);
    expect(fake.history.puts[0]?.engine).toBe('live');
  });

  it('saves the reading when it arrives', async () => {
    vi.useFakeTimers();
    const { fake, controller } = setup({ settings: { showReadings: true } }, { historyDelayMs: 1000 });
    void controller.start();
    fake.engine(0).row({ translation: 'はい' });
    await controller.stop();
    expect(fake.history.puts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.history.puts).toHaveLength(2);
    const entry = fake.history.puts[1]?.entries[0];
    expect(entry?.type === 'row' && entry.row.reading).toBe('romaji(はい)');
  });

  it('never lets a history failure affect the conversation', async () => {
    vi.useFakeTimers();
    const { fake, controller, state } = setup({}, { historyDelayMs: 1000 });
    fake.history.failPuts = true;
    void controller.start();
    fake.engine(0).row();
    await vi.advanceTimersByTimeAsync(1000);
    fake.engine(0).row();
    expect(state()).toMatchObject({ running: true, error: null });
    expect(rowsOf(controller)).toHaveLength(2);

    fake.history.put.mockImplementation(() => {
      throw new Error('synchronous failure');
    });
    await controller.stop();
    expect(state().error).toBeNull();
  });

  it('begins a new session on each start', async () => {
    const { fake, controller } = setup();
    void controller.start();
    fake.engine(0).row({ original: 'one' });
    await controller.stop();
    void controller.start();
    fake.engine(1).row({ original: 'two' });
    await controller.stop();
    const [first, second] = fake.history.puts;
    expect(first?.id).toBeDefined();
    expect(second?.id).not.toBe(first?.id);
    expect(second?.entries.map((entry) => entry.type === 'row' && entry.row.original)).toEqual(['two']);
  });

  it('a normal conversation saves one session, updated in place, with every row', async () => {
    const { fake, controller } = setup({}, { historyDelayMs: 10 });
    void controller.start();
    fake.engine(0).row({ original: 'one' });
    await wait(30);
    fake.engine(0).row({ original: 'two' });
    await wait(30);
    fake.engine(0).row({ original: 'three' });
    await controller.stop();
    await settle();

    expect(fake.history.get).toHaveBeenCalled(); // re-saves check first
    expect(new Set(fake.history.puts.map((session) => session.id)).size).toBe(1);
    expect(await originalsInStore(fake)).toEqual([['one', 'two', 'three']]);
  });

  it('does not bring back a session deleted mid-conversation: a new one holds only the new row', async () => {
    const { fake, controller } = setup({}, { historyDelayMs: 10 });
    void controller.start();
    fake.engine(0).row({ original: 'private one' });
    fake.engine(0).row({ original: 'private two' });
    await wait(30);
    const [firstId] = fake.history.puts.map((session) => session.id);
    expect(await originalsInStore(fake)).toEqual([['private one', 'private two']]);

    await fake.history.delete(firstId!);
    fake.engine(0).row({ original: 'after delete' });
    await wait(30);

    expect(await originalsInStore(fake)).toEqual([['after delete']]);
    const [summary] = await fake.history.list();
    expect(summary?.id).not.toBe(firstId);
    // The rows stay on screen: only the saved history was deleted.
    expect(rowsOf(controller).map((row) => row.original)).toEqual(['private one', 'private two', 'after delete']);

    // The new session goes on as normal.
    fake.engine(0).row({ original: 'later' });
    await controller.stop();
    await settle();
    expect(await originalsInStore(fake)).toEqual([['after delete', 'later']]);
  });

  it('after Delete all, stop saves only the rows that were never saved', async () => {
    const { fake, controller } = setup({}, { historyDelayMs: 10 });
    void controller.start();
    fake.engine(0).row({ original: 'private one' });
    await wait(30);
    fake.engine(0).row({ original: 'private two', final: false });
    await fake.history.clear();

    // Stop finalises the open row, which was never saved: it alone may be saved.
    await controller.stop();
    await settle();
    expect(await originalsInStore(fake)).toEqual([['private two']]);
  });

  it('saves nothing after Delete all then stop', async () => {
    const { fake, controller } = setup({}, { historyDelayMs: 10 });
    void controller.start();
    fake.engine(0).row({ original: 'private one' });
    fake.engine(0).row({ original: 'private two' });
    await wait(30);
    await fake.history.clear();
    const putsBefore = fake.history.puts.length;

    // A row that is updated again after the deletion counts as already saved.
    fake.engine(0).row({ id: 'r1', original: 'private one' });
    await controller.stop();
    await wait(30);
    expect(fake.history.puts).toHaveLength(putsBefore);
    expect(await fake.history.list()).toEqual([]);
  });

  it('saves nothing when a late reading arrives for a row of a deleted session', async () => {
    const { fake, controller } = setup({ settings: { showReadings: true } }, { historyDelayMs: 10 });
    let deliver: (reading: string) => void = () => undefined;
    fake.gemini.reading.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          deliver = resolve;
        }),
    );
    void controller.start();
    fake.engine(0).row({ original: 'private', translation: 'ひみつ' });
    await controller.stop();
    await settle();
    expect(fake.history.puts).toHaveLength(1);

    await fake.history.clear();
    deliver('himitsu');
    await wait(30);

    expect(rowsOf(controller)[0]?.reading).toBe('himitsu');
    expect(fake.history.puts).toHaveLength(1);
    expect(await fake.history.list()).toEqual([]);
  });

  it('never runs two saves at once: a save waits for the existence check of the one before', async () => {
    const { fake, controller } = setup({}, { historyDelayMs: 10 });
    void controller.start();
    fake.engine(0).row({ original: 'one' });
    await wait(30);
    expect(fake.history.puts).toHaveLength(1);

    let release: () => void = () => undefined;
    const realGet = fake.history.get.getMockImplementation()!;
    fake.history.get.mockImplementationOnce(
      (id) =>
        new Promise((resolve) => {
          release = () => resolve(realGet(id));
        }),
    );
    fake.engine(0).row({ original: 'two' });
    await wait(30); // the second save is now waiting on its existence check
    fake.engine(0).row({ original: 'three' });
    await controller.stop(); // asks for a third save while the second is pending
    await settle();
    expect(fake.history.get).toHaveBeenCalledTimes(1);
    expect(fake.history.puts).toHaveLength(1);

    release();
    await wait(30);
    expect(fake.history.get).toHaveBeenCalledTimes(2);
    // The second save reads the rows after its check, so it already holds all three.
    expect(fake.history.puts.map((session) => session.entries.length)).toEqual([1, 3, 3]);
    expect(await originalsInStore(fake)).toEqual([['one', 'two', 'three']]);
  });

  it('treats a failed existence check as deleted and keeps the conversation going', async () => {
    const { fake, controller, state } = setup({}, { historyDelayMs: 10 });
    void controller.start();
    fake.engine(0).row({ original: 'one' });
    await wait(30);
    fake.history.get.mockRejectedValueOnce(new Error('store unavailable'));
    fake.engine(0).row({ original: 'two' });
    await wait(30);
    expect(state()).toMatchObject({ running: true, error: null });
    expect((await originalsInStore(fake)).sort()).toEqual([['one'], ['two']]);
  });

  it('saves rows in the same order as on screen, starting when the earliest row began', async () => {
    const { fake, controller } = setup({}, { historyDelayMs: 10 });
    void controller.start();
    const engine = fake.engine(0);
    engine.row({ id: 'b', at: 2000, original: 'second' });
    await wait(30);
    engine.row({ id: 'a', at: 1000, original: 'first, arrived late' });
    engine.row({ id: 'c', at: 3000, original: 'third' });
    await controller.stop();
    await settle();

    expect(await originalsInStore(fake)).toEqual([['first, arrived late', 'second', 'third']]);
    const last = fake.history.puts.at(-1);
    expect(last?.startedAt).toBe(1000);
    expect(last?.title).toBe('first, arrived late');
    expect(rowsOf(controller).map((row) => row.original)).toEqual(['first, arrived late', 'second', 'third']);
  });

  it('records the fallback engine for a session that fell back', async () => {
    const { fake, controller } = setup({ settings: { engine: 'auto' } });
    void controller.start();
    fake.engine(0).row({ original: 'from live' });
    fake.engine(0).fail('live-unavailable');
    await settle(20);
    fake.engine(1).row({ original: 'from standard' });
    await controller.stop();
    const last = fake.history.puts.at(-1);
    expect(last?.engine).toBe('standard');
    expect(last?.entries).toHaveLength(2);
    expect(new Set(fake.history.puts.map((session) => session.id)).size).toBe(1);
  });
});

describe('clear', () => {
  it('empties the rows on screen, keeps history and starts a new session on the next row', async () => {
    const { fake, controller } = setup();
    void controller.start();
    fake.engine(0).row({ original: 'before clear' });
    await controller.stop();
    expect(fake.history.puts).toHaveLength(1);

    controller.clear();
    expect(rowsOf(controller)).toEqual([]);
    expect(fake.history.delete).not.toHaveBeenCalled();
    expect(fake.history.clear).not.toHaveBeenCalled();

    void controller.start();
    fake.engine(1).row({ original: 'after clear' });
    await controller.stop();
    const ids = new Set(fake.history.puts.map((session) => session.id));
    expect(ids.size).toBe(2);
  });

  it('starts a new session for rows after a clear in the same run', async () => {
    const { fake, controller } = setup();
    void controller.start();
    fake.engine(0).row({ original: 'one' });
    controller.clear();
    fake.engine(0).row({ original: 'two' });
    await controller.stop();
    const byId = new Map(fake.history.puts.map((session) => [session.id, session]));
    expect([...byId.values()].map((session) => session.entries.length)).toEqual([1, 1]);
  });
});
