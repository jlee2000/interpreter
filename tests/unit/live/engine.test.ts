import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EngineDeps, EngineEvent, EngineStartOptions, GeminiService, ModelConfig } from '../../../src/contracts';
import { MicError } from '../../../src/contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../../src/config/languages';
import { ManualClock } from '../../../src/live/clock';
import { createLiveEngineWith } from '../../../src/live/engine';
import { FAKE_KEY, FakeGate, FakeMic, FakePlayer, FakeServer, FakeSpeech, FakeWakeLock, advance, flushMicrotasks, tone } from './fakes';

const MODELS: ModelConfig = {
  apiVersion: 'v1beta',
  liveTranslate: 'gemini-4-live-translate',
  text: 't',
  vision: 'v',
  audio: 'a',
  judge: 'j',
  thinking: {},
};
const partner = PARTNER_LANGUAGES[0]!;

function make() {
  const clock = new ManualClock();
  const calls: string[] = [];
  const server = new FakeServer(clock);
  const mic = new FakeMic(calls);
  const player = new FakePlayer(clock, calls);
  const gate = new FakeGate(clock, 400);
  const wakeLock = new FakeWakeLock(calls);
  const deps: EngineDeps = {
    mic,
    player,
    speech: new FakeSpeech(calls),
    gate,
    wakeLock,
    gemini: {} as GeminiService,
    apiKey: FAKE_KEY,
    models: MODELS,
  };
  const engine = createLiveEngineWith(deps, { clock, WebSocketImpl: server.Impl });
  const events: EngineEvent[] = [];
  engine.onEvent((event) => events.push(event));
  return { clock, calls, server, mic, player, gate, wakeLock, deps, engine, events };
}

type Context = ReturnType<typeof make>;

const options = (overrides: Partial<EngineStartOptions> = {}): EngineStartOptions => ({
  mode: 'two-way',
  direction: 'auto',
  home: HOME_LANGUAGE,
  partner,
  speechOutput: true,
  ...overrides,
});

async function startEngine(context: Context, overrides: Partial<EngineStartOptions> = {}) {
  const done = context.engine.start(options(overrides));
  await advance(context.clock, 200);
  await done;
  return context;
}

const statuses = (events: EngineEvent[]) => events.flatMap((e) => (e.type === 'status' ? [e.status] : []));

afterEach(() => vi.unstubAllGlobals());

describe('Live engine: start', () => {
  it('unlocks the player and speech and starts the microphone before its first await', () => {
    const context = make();
    void context.engine.start(options());
    // Nothing has been awaited yet: these ran synchronously inside the "tap".
    expect(context.calls.slice(0, 3)).toEqual(['player.unlock', 'speech.unlock', 'mic.start']);
    expect(context.calls).toContain('wakeLock.acquire');
  });

  it('reaches listening once both sessions have completed setup', async () => {
    const context = await startEngine(make());
    expect(statuses(context.events)).toEqual(['starting', 'listening']);
    expect(context.server.sockets.map((s) => s.target).sort()).toEqual(['en', 'ja']);
    expect(context.server.sockets[0]?.url).toContain(`key=${FAKE_KEY}`);
  });

  it('turns a microphone error into a mic error event, tears down and resolves', async () => {
    const context = make();
    context.mic.startError = new MicError('permission-denied', 'denied');
    const done = context.engine.start(options());
    await advance(context.clock, 200);
    await expect(done).resolves.toBeUndefined();
    const errors = context.events.filter((e) => e.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ error: { kind: 'mic', micError: 'permission-denied' } });
    expect(context.calls).toContain('mic.stop');
    expect(context.calls).toContain('wakeLock.release');
    expect(context.server.sockets.every((s) => s.readyState === 3)).toBe(true);
    const count = context.events.length;
    await advance(context.clock, 2000);
    expect(context.events.length).toBe(count); // nothing after the error
  });

  it('a bad key ends the run with gemini bad-key, tears everything down, and says nothing after', async () => {
    const context = make();
    context.server.onSetup = (socket) => context.clock.setTimeout(() => socket.drop(1007, 'API key not valid. Please pass a valid API key.'), 20);
    const done = context.engine.start(options());
    await advance(context.clock, 500);
    await done;
    const last = context.events[context.events.length - 1];
    expect(last).toMatchObject({ type: 'error', error: { kind: 'gemini', geminiError: 'bad-key' } });
    expect(JSON.stringify(context.events)).not.toContain(FAKE_KEY);
    expect(context.mic.running).toBe(false);
    expect(context.wakeLock.held).toBe(false);
    await context.engine.stop();
    expect(context.events[context.events.length - 1]).toBe(last);
  });

  it('a microphone that dies silently ends the run with a mic error', async () => {
    const context = await startEngine(make());
    const t0 = context.clock.now();
    context.mic.feed(context.clock, () => tone(1600, 3000), (t) => t > t0 + 1000); // stops after 1 s
    await advance(context.clock, 5500);
    expect(context.events.filter((e) => e.type === 'error')).toEqual([]); // a short stall is fine
    await advance(context.clock, 1000);
    expect(context.events.pop()).toMatchObject({ type: 'error', error: { kind: 'mic', micError: 'interrupted' } });
    expect(context.mic.running).toBe(false);
    expect(context.server.sockets.every((s) => s.readyState === 3)).toBe(true);
  });

  it('a microphone error while running ends the run with a mic error', async () => {
    const context = await startEngine(make());
    context.mic.fail('interrupted');
    expect(context.events.pop()).toMatchObject({ type: 'error', error: { kind: 'mic', micError: 'interrupted' } });
    expect(context.wakeLock.held).toBe(false);
  });

  it('a microphone that never starts does not leave the engine waiting for ever', async () => {
    const context = make();
    context.mic.start = () => new Promise<void>(() => undefined); // never settles
    const done = context.engine.start(options());
    await advance(context.clock, 31_000, 500);
    await done;
    expect(context.events.pop()).toMatchObject({ type: 'error', error: { kind: 'mic', micError: 'unknown' } });
  });

  it('is live-unavailable when the device is offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const context = make();
    await context.engine.start(options());
    expect(context.events.pop()).toMatchObject({ type: 'error', error: { kind: 'live-unavailable' } });
    expect(context.server.sockets).toHaveLength(0);
    expect(context.mic.running).toBe(false);
  });
});

describe('Live engine: stop', () => {
  it('releases the microphone and the player before stop() returns its promise', async () => {
    const context = await startEngine(make());
    context.calls.length = 0;
    const promise = context.engine.stop();
    expect(context.calls).toContain('mic.stop');
    expect(context.calls).toContain('player.flush');
    await promise;
  });

  it('is idempotent and silent afterwards; open rows are final', async () => {
    const context = await startEngine(make());
    context.server.latest('en')?.input('こんにちは', 'ja');
    await context.engine.stop();
    const rows = context.events.filter((e) => e.type === 'row');
    expect(rows[rows.length - 1]).toMatchObject({ row: { final: true } });
    expect(context.events[context.events.length - 1]).toEqual({ type: 'status', status: 'stopped' });
    expect(context.server.sockets.every((s) => s.clientClose?.code === 1000)).toBe(true);
    expect(context.gate.blocked).toBe(false);
    expect(context.wakeLock.held).toBe(false);
    const count = context.events.length;
    await context.engine.stop();
    context.mic.emit(tone(1600, 3000));
    context.server.latest('en')?.output('late', 'en');
    await advance(context.clock, 2000);
    expect(context.events.length).toBe(count);
  });

  it('stop during start ends quietly', async () => {
    const context = make();
    const done = context.engine.start(options());
    await context.engine.stop();
    await advance(context.clock, 500);
    await done;
    expect(context.events.filter((e) => e.type === 'error')).toEqual([]);
    expect(statuses(context.events).pop()).toBe('stopped');
  });
});

describe('Live engine: speech output', () => {
  /** Talk: loud frames with a short dip every half second, as speech has. */
  const talk = (t: number) => tone(1600, Math.round(t / 100) % 5 === 4 ? 100 : 3000);
  const speechFrames = (_context: Context, from: number, to: number) => (t: number) =>
    t >= from && t < to ? talk(t) : new Int16Array(1600);

  it('two-way: holds translated audio while someone talks and plays it once they pause', async () => {
    const context = await startEngine(make());
    const t0 = context.clock.now();
    context.mic.feed(context.clock, speechFrames(context, t0, t0 + 3000));
    await advance(context.clock, 1000);
    const en = context.server.latest('en');
    en?.output('Hello.', 'en');
    en?.audio(tone(6000, 9000)); // arrives while the speaker is still talking
    await advance(context.clock, 500);
    expect(context.player.played).toHaveLength(0);
    expect(context.gate.blocked).toBe(false);
    await advance(context.clock, 2200); // the last speech frame is at t0+2900; 600 ms later it plays
    expect(context.player.played).toHaveLength(1);
    expect(context.player.played[0]!.start - t0).toBeGreaterThanOrEqual(3500);
    expect(context.player.played[0]!.start - t0).toBeLessThan(3800);
    expect(context.gate.blocked).toBe(true);
    expect(statuses(context.events)).toContain('speaking');
    await advance(context.clock, 1000);
    expect(context.gate.blocked).toBe(false);
    expect(statuses(context.events).pop()).toBe('listening');
  });

  it('two-way: plays held audio anyway after the bound when the talk never pauses', async () => {
    const context = await startEngine(make());
    context.mic.feed(context.clock, talk);
    await advance(context.clock, 500);
    context.server.latest('en')?.output('Hello.', 'en');
    context.server.latest('en')?.audio(tone(6000, 9000));
    await advance(context.clock, 30_000, 250);
    expect(context.player.played).toHaveLength(0); // a long speaker is not talked over at 15 s (audit L-03)
    await advance(context.clock, 29_000, 250);
    expect(context.player.played).toHaveLength(0);
    await advance(context.clock, 1500, 250);
    expect(context.player.played).toHaveLength(1); // the 60 s bound only stops audio piling up
  });

  it('two-way: rows play in the order they began, and chunks for the playing row are appended', async () => {
    const context = await startEngine(make());
    const t0 = context.clock.now();
    context.mic.feed(context.clock, speechFrames(context, t0, t0 + 1000));
    await advance(context.clock, 300);
    const en = context.server.latest('en')!;
    const ja = context.server.latest('ja')!;
    en.input('はい', 'ja');
    en.output('Yes.', 'en');
    await advance(context.clock, 100);
    ja.input(' Okay.', 'en');
    ja.output('わかった。', 'ja');
    ja.audio(tone(6000, 5000)); // the second row's audio arrives first, while someone talks
    en.audio(tone(24000, 7000)); // one second long
    await advance(context.clock, 1600);
    expect(context.player.played.map((p) => p.samples[0])).toEqual([7000]);
    en.audio(tone(6000, 7001)); // appended while the first row plays
    await advance(context.clock, 2000);
    expect(context.player.played.map((p) => p.samples[0])).toEqual([7000, 7001, 5000]);
  });

  it('listen mode: plays at once and never closes the gate', async () => {
    const context = await startEngine(make(), { mode: 'listen' });
    expect(context.server.sockets.map((s) => s.target)).toEqual(['en']);
    context.mic.feed(context.clock, () => tone(1600, 3000));
    const en = context.server.latest('en')!;
    en.input('こんにちは', 'ja');
    en.output('Hello.', 'en');
    en.audio(tone(6000, 9000));
    expect(context.player.played).toHaveLength(1);
    await advance(context.clock, 500);
    expect(context.gate.history).toEqual([]);
    expect(en.frames.filter((f) => !f.zero).length).toBeGreaterThan(0);
    expect(statuses(context.events)).not.toContain('speaking');
  });

  it('with speech output off, audio is dropped and the gate never closes; turning it off flushes', async () => {
    const context = await startEngine(make(), { speechOutput: false });
    const en = context.server.latest('en')!;
    en.output('Hello.', 'en');
    en.audio(tone(6000, 9000));
    await advance(context.clock, 1000);
    expect(context.player.played).toHaveLength(0);
    expect(context.gate.history).toEqual([]);

    context.engine.setSpeechOutput(true);
    en.audio(tone(6000, 9000));
    await advance(context.clock, 100);
    expect(context.player.playing).toBe(true);
    context.engine.setSpeechOutput(false);
    expect(context.player.playing).toBe(false);
    expect(context.calls).toContain('player.flush');
    await flushMicrotasks();
  });
});

describe('Live engine: frames', () => {
  it('replaces frames with zeros while the gate is closed and keeps the cadence when the microphone stalls', async () => {
    const context = await startEngine(make());
    const t0 = context.clock.now();
    context.mic.feed(context.clock, () => tone(1600, 3000), (t) => t > t0 + 1000 && t < t0 + 3000);
    await advance(context.clock, 4000);
    const frames = context.server.latest('ja')!.frames.filter((f) => f.t > t0);
    const gaps = frames.slice(1).map((f, i) => f.t - frames[i]!.t);
    // Silence starts about 500 ms after the last real frame, then flows every 100 ms.
    expect(Math.max(...gaps)).toBeLessThanOrEqual(600);
    const stalled = frames.filter((f) => f.t > t0 + 1600 && f.t < t0 + 2900);
    expect(stalled.length).toBeGreaterThanOrEqual(12);
    expect(stalled.every((f) => f.zero)).toBe(true);
    expect(frames.filter((f) => f.t > t0 + 3000).every((f) => !f.zero)).toBe(true); // real frames take over at once
    context.gate.setPlaying('pcm', true);
    context.mic.emit(tone(1600, 3000));
    expect(context.server.latest('ja')!.frames.pop()?.zero).toBe(true);
  });

  it('late microphone frames are never padded with silence (audit L-07)', async () => {
    for (const lateMs of [180, 300, 450]) {
      const context = await startEngine(make());
      const t0 = context.clock.now();
      // Frames due every 100 ms; those due during a busy stretch arrive together at its end.
      for (let k = 0; k < 12; k++) {
        const due = t0 + 100 * (k + 1);
        const blockEnd = t0 + 550 + lateMs;
        const at = due > t0 + 550 && due < blockEnd ? blockEnd + k : due;
        context.clock.setTimeout(() => context.mic.emit(tone(1600, 3000)), at - context.clock.now());
      }
      await advance(context.clock, 1400, 10);
      const sent = context.server.latest('ja')!.frames.filter((f) => f.t > t0 && f.t <= t0 + 1300);
      expect(sent.map((f) => (f.zero ? 'Z' : 'R')).join(''), `held ${lateMs} ms`).toBe('RRRRRRRRRRRR');
      await context.engine.stop();
    }
  });

  it('stop() clears the microphone-start deadline (audit L-12a)', async () => {
    const context = make();
    const timers: Array<{ ms: number; cleared: boolean; id: unknown }> = [];
    const setTimeout = context.clock.setTimeout.bind(context.clock);
    const clearTimeout = context.clock.clearTimeout.bind(context.clock);
    context.clock.setTimeout = (callback, ms) => {
      const id = setTimeout(callback, ms);
      timers.push({ ms, cleared: false, id });
      return id;
    };
    context.clock.clearTimeout = (id) => {
      for (const timer of timers) if (timer.id === id) timer.cleared = true;
      clearTimeout(id);
    };
    context.mic.start = () => new Promise<void>(() => undefined); // never settles
    void context.engine.start(options());
    await advance(context.clock, 300);
    await context.engine.stop();
    const deadline = timers.find((t) => t.ms === 30_000);
    expect(deadline?.cleared).toBe(true);
  });

  it('endTurn is a no-op and setDirection routes frames', async () => {
    const context = await startEngine(make());
    context.engine.endTurn();
    context.engine.setDirection('to-home');
    context.mic.emit(tone(1600, 3000));
    expect(context.server.latest('en')!.frames.pop()?.zero).toBe(false);
    expect(context.server.latest('ja')!.frames.pop()?.zero).toBe(true);
  });
});
