import { describe, expect, it } from 'vitest';
import type { ConversationMode, Direction } from '../../../src/contracts';
import { ManualClock } from '../../../src/live/clock';
import { Coordinator, type CoordinatorEvent, type CoordinatorTimings } from '../../../src/live/coordinator';
import { openLiveSession } from '../../../src/live/session';
import { FAKE_KEY, FakeServer, flushMicrotasks, tone } from './fakes';

function make(options: { mode?: ConversationMode; direction?: Direction; timings?: Partial<CoordinatorTimings> } = {}) {
  const clock = new ManualClock();
  const server = new FakeServer(clock);
  const coordinator = new Coordinator({
    mode: options.mode ?? 'two-way',
    direction: options.direction ?? 'auto',
    home: 'en',
    partner: 'ja',
    clock,
    ...(options.timings ? { timings: options.timings } : {}),
    connect: (target) =>
      openLiveSession({ apiKey: FAKE_KEY, model: 'gemini-4-live-translate', apiVersion: 'v1beta', targetLanguage: target, WebSocketImpl: server.Impl }),
  });
  const events: Array<{ t: number; event: CoordinatorEvent }> = [];
  coordinator.onEvent((event) => events.push({ t: clock.now(), event }));
  const of = <T extends CoordinatorEvent['type']>(type: T) =>
    events.filter((e) => e.event.type === type).map((e) => e.event as Extract<CoordinatorEvent, { type: T }>);
  return { clock, server, coordinator, events, of };
}

async function started(context: ReturnType<typeof make>) {
  const ready = context.coordinator.start();
  context.clock.advance(100);
  expect(await ready).toBe(true);
  return context;
}

const speech = tone(1600, 3000);

describe('coordinator: lifecycle', () => {
  it('runs two sessions in two-way mode and is listening only when both have completed setup', async () => {
    const context = make();
    const ready = context.coordinator.start();
    context.clock.advance(0);
    expect(context.server.sockets.map((s) => s.target).sort()).toEqual(['en', 'ja']);
    const [first] = context.server.sockets;
    first?.setupComplete();
    expect(context.coordinator.state).toBe('connecting');
    context.clock.advance(100); // the second completes setup
    expect(await ready).toBe(true);
    expect(context.of('state').map((e) => e.state)).toEqual(['connecting', 'listening']);
  });

  it('runs one session targeting the home language in Listen mode', async () => {
    const context = await started(make({ mode: 'listen' }));
    expect(context.server.sockets.map((s) => s.target)).toEqual(['en']);
    context.coordinator.pushFrame(speech);
    expect(context.server.sockets[0]?.frames[0]?.zero).toBe(false);
  });

  it('stop closes every session with 1000 and finalizes open rows', async () => {
    const context = await started(make());
    context.server.latest('en')?.input('こんにちは', 'ja');
    context.coordinator.stop();
    expect(context.server.sockets.every((s) => s.clientClose?.code === 1000)).toBe(true);
    const rows = context.of('row');
    expect(rows[rows.length - 1]).toMatchObject({ row: { original: 'こんにちは', final: true } });
    expect(context.of('state').pop()).toEqual({ type: 'state', state: 'stopped' });
    context.coordinator.stop(); // idempotent
  });
});

describe('coordinator: routing', () => {
  const lastFrame = (context: ReturnType<typeof make>, target: string) => {
    const frames = context.server.latest(target)?.frames ?? [];
    return frames[frames.length - 1];
  };

  it('auto: both sessions get the same real frames', async () => {
    const context = await started(make());
    context.coordinator.pushFrame(speech);
    expect(lastFrame(context, 'en')?.zero).toBe(false);
    expect(lastFrame(context, 'ja')?.zero).toBe(false);
  });

  it('to-partner: only the partner-target session gets real frames; the other gets zeros and stays open', async () => {
    const context = await started(make({ direction: 'to-partner' }));
    context.coordinator.pushFrame(speech);
    expect(lastFrame(context, 'ja')?.zero).toBe(false);
    expect(lastFrame(context, 'en')?.zero).toBe(true);
    expect(lastFrame(context, 'en')?.samples.length).toBe(1600);
  });

  it('to-home: only the home-target session gets real frames; switching back is instant', async () => {
    const context = await started(make({ direction: 'to-home' }));
    context.coordinator.pushFrame(speech);
    expect(lastFrame(context, 'en')?.zero).toBe(false);
    expect(lastFrame(context, 'ja')?.zero).toBe(true);
    context.coordinator.setDirection('auto');
    context.coordinator.pushFrame(speech);
    expect(lastFrame(context, 'ja')?.zero).toBe(false);
    expect(context.server.sockets).toHaveLength(2);
  });

  it('forwards only translated audio with speech in it, tagged with its row and target', async () => {
    const context = await started(make());
    const en = context.server.latest('en');
    en?.audio(tone(6000, 30)); // silent part: dropped
    en?.output('Hello.', 'en');
    en?.audio(tone(6000, 8000));
    en?.audio(tone(6000, 0));
    en?.audio(tone(6000, 7000));
    const audio = context.of('audio');
    const rows = context.of('row');
    expect(audio.map((a) => a.samples[0])).toEqual([8000, 0, 7000]); // the short pause inside the phrase is kept
    expect(new Set(audio.map((a) => a.rowId))).toEqual(new Set([rows[0]?.row.id]));
    expect(audio.every((a) => a.target === 'en')).toBe(true);
  });
});

describe('coordinator: reconnection', () => {
  it('reconnects a dropped session at once, without queueing its audio', async () => {
    const context = await started(make());
    const before = context.server.sockets.length;
    context.server.latest('ja')?.drop(1006);
    expect(context.coordinator.state).toBe('reconnecting');
    expect(context.server.sockets.length).toBe(before + 1); // a new socket right away, no delay
    context.coordinator.pushFrame(speech); // the lost session gets nothing; the other gets the frame
    expect(context.server.latest('ja')?.frames ?? []).toHaveLength(0);
    context.clock.advance(100);
    expect(context.coordinator.state).toBe('listening');
    expect(context.of('notice')).toHaveLength(1);
    context.coordinator.pushFrame(speech);
    expect(context.server.latest('ja')?.frames).toHaveLength(1);
  });

  it('reconnects after 1011 and after a 1008 inactivity close', async () => {
    const context = await started(make());
    context.server.latest('en')?.drop(1011, 'Internal error');
    context.clock.advance(100);
    context.clock.advance(20_000);
    context.server.latest('ja')?.drop(1008, 'Session closed due to client inactivity.');
    context.clock.advance(100);
    expect(context.coordinator.state).toBe('listening');
    expect(context.of('fatal')).toEqual([]);
  });

  it('gives up with live-unavailable after three failed attempts in a row, with short backoff', async () => {
    const context = make();
    let attempts = 0;
    context.server.onConnect = (socket) => {
      if (socket.url && ++attempts > 0) context.clock.setTimeout(() => socket.drop(1006), 10);
      return true;
    };
    void context.coordinator.start();
    context.clock.advance(5000);
    const fatal = context.of('fatal');
    expect(fatal).toHaveLength(1);
    expect(fatal[0]?.error.kind).toBe('live-unavailable');
    expect(fatal[0]?.error.detail).toMatch(/3 failed connection attempts/);
    expect(context.server.sockets.length).toBeLessThanOrEqual(6); // 3 per session, then stop
    const trace = context.of('trace').map((e) => e.trace);
    expect(trace.filter((t) => t.what === 'retry-wait').map((t) => t.ms)).toContain(300);
  });

  it('a bad key (1007) is fatal at once: gemini bad-key, no retry', async () => {
    const context = make();
    context.server.onSetup = (socket) =>
      context.clock.setTimeout(() => socket.drop(1007, 'API key not valid. Please pass a valid API key.'), 20);
    const ready = context.coordinator.start();
    context.clock.advance(5000);
    expect(await ready).toBe(false);
    const fatal = context.of('fatal');
    expect(fatal).toHaveLength(1);
    expect(fatal[0]?.error).toMatchObject({ kind: 'gemini', geminiError: 'bad-key' });
    expect(context.server.sockets).toHaveLength(2); // one per session, no retries
    expect(JSON.stringify(context.events)).not.toContain(FAKE_KEY);
  });

  it('other 1007 and an unknown model are fatal live-unavailable without retry', async () => {
    for (const [code, reason] of [
      [1007, 'Request contains an invalid argument.'],
      [1008, 'models/gemini-x is not found for API version v1beta, or is not supported for bidiGenerateContent.'],
    ] as const) {
      const context = make();
      context.server.onSetup = (socket) => context.clock.setTimeout(() => socket.drop(code, reason), 20);
      void context.coordinator.start();
      context.clock.advance(5000);
      expect(context.of('fatal')[0]?.error.kind).toBe('live-unavailable');
      expect(context.server.sockets).toHaveLength(2);
    }
  });

  it('races a second connection when the first is slow, keeps the winner and closes the loser', async () => {
    const context = make();
    let count = 0;
    context.server.onConnect = (socket) => {
      count += 1;
      // The first socket of each session takes 5 s to open; later ones are quick.
      context.clock.setTimeout(() => socket.accept(), count <= 2 ? 5000 : 0);
      return true;
    };
    const ready = context.coordinator.start();
    context.clock.advance(1200);
    expect(await ready).toBe(true);
    expect(context.server.sockets).toHaveLength(4);
    context.clock.advance(5000);
    const slow = context.server.sockets.slice(0, 2);
    expect(slow.every((s) => s.readyState === 3)).toBe(true);
    expect(context.server.open('en')).toHaveLength(1);
    expect(context.server.open('ja')).toHaveLength(1);
  });

  it('on goAway opens the replacement before the old session ends, then retires the old one', async () => {
    const context = await started(make());
    const old = context.server.latest('en');
    old?.push({ goAway: { timeLeft: '50s' } });
    expect(context.server.sockets).toHaveLength(3); // replacement opened at once
    expect(context.coordinator.state).toBe('listening');
    context.clock.advance(100);
    const replacement = context.server.latest('en');
    expect(replacement).not.toBe(old);
    context.coordinator.pushFrame(speech);
    expect(replacement?.frames[0]?.zero).toBe(false);
    expect(old?.frames[old.frames.length - 1]?.zero).toBe(true); // the old one drains on silence
    old?.output('late tail.', 'en'); // its last words still make it to a row
    expect(context.of('row').pop()?.row.translation).toBe('late tail.');
    context.clock.advance(5000);
    expect(old?.clientClose?.code).toBe(1000);
    expect(context.of('fatal')).toEqual([]);
  });

  it('replaces a session that stalls without closing (no transcripts or bookkeeping for 30 s)', async () => {
    const context = await started(make());
    const stuck = context.server.latest('ja')!;
    const healthy = context.server.latest('en')!;
    for (let t = 0; t < 31_000; t += 1000) {
      healthy.push({ usageMetadata: { totalTokenCount: 50 } }); // the other one keeps reporting progress
      stuck.audio(tone(6000, 0)); // the stuck one only streams silent audio, as observed
      context.coordinator.pushFrame(speech);
      context.clock.advance(1000);
    }
    const stalled = context.of('trace').filter((e) => e.trace.what === 'stalled');
    expect(stalled.map((e) => e.trace.target)).toEqual(['ja']);
    const replacement = context.server.latest('ja')!;
    expect(replacement).not.toBe(stuck);
    expect(context.server.latest('en')).toBe(healthy);
    expect(context.coordinator.state).toBe('listening'); // the swap is seamless
    context.coordinator.pushFrame(speech);
    expect(replacement.frames.pop()?.zero).toBe(false);
    context.clock.advance(5000);
    expect(stuck.clientClose?.code).toBe(1000);
  });

  it('a session that keeps dying right after setup ends the run', async () => {
    const context = await started(make());
    for (let i = 0; i < 3; i++) {
      context.server.latest('ja')?.drop(1011);
      context.clock.advance(200);
    }
    await flushMicrotasks();
    expect(context.of('fatal')[0]?.error.kind).toBe('live-unavailable');
  });
});
