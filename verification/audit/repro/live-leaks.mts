/**
 * Leaks across many Live start/stop cycles on the SAME shared microphone and player, as the
 * app does. Offline: fake server, manual clock.
 *
 *   npx tsx verification/audit/repro/live-leaks.mts
 *
 * After each cycle: timers still pending on the clock, microphone and player listeners still
 * attached, sockets not closed, events received after stop()/error.
 */
import type { EngineDeps, EngineEvent, GeminiService, ModelConfig } from '../../../src/contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../../src/config/languages';
import { ManualClock } from '../../../src/live/clock';
import { createLiveEngineWith } from '../../../src/live/engine';
import { FAKE_KEY, FakeGate, FakeMic, FakePlayer, FakeServer, FakeSpeech, FakeWakeLock, advance, tone } from '../../../tests/unit/live/fakes';

const MODELS: ModelConfig = { apiVersion: 'v1beta', liveTranslate: 'gemini-4-live-translate', text: 't', vision: 'v', audio: 'a', judge: 'j', thinking: {} };
const clock = new ManualClock();
const server = new FakeServer(clock);
const mic = new FakeMic();
const player = new FakePlayer(clock);
const playerListeners = () => (player as unknown as { listeners: Set<unknown> }).listeners.size;

type Kind = 'stop-running' | 'stop-connecting' | 'stop-mic-pending' | 'bad-key' | 'drop-and-stop' | 'goaway-and-stop';
const kinds: Kind[] = ['stop-running', 'stop-connecting', 'stop-mic-pending', 'bad-key', 'drop-and-stop', 'goaway-and-stop'];
const report: Record<string, { cycles: number; maxTimers: number; maxMicListeners: number; maxPlayerListeners: number; openSockets: number; lateEvents: number }> = {};
const realStart = mic.start.bind(mic);

for (let cycle = 0; cycle < 60; cycle++) {
  const kind = kinds[cycle % kinds.length]!;
  server.onSetup = (socket) => {
    clock.setTimeout(() => (kind === 'bad-key' ? socket.drop(1007, 'API key not valid. Please pass a valid API key.') : socket.setupComplete()), 50);
  };
  mic.start = kind === 'stop-mic-pending' ? () => new Promise<void>(() => undefined) : realStart;
  const deps: EngineDeps = {
    mic,
    player,
    speech: new FakeSpeech(),
    gate: new FakeGate(clock, 500),
    wakeLock: new FakeWakeLock(),
    gemini: {} as GeminiService,
    apiKey: FAKE_KEY,
    models: MODELS,
  };
  const engine = createLiveEngineWith(deps, { clock, WebSocketImpl: server.Impl });
  let ended = false;
  let late = 0;
  engine.onEvent((event: EngineEvent) => {
    if (ended) late += 1;
    if (event.type === 'error') ended = true;
  });
  const started = engine.start({ mode: 'two-way', direction: 'auto', home: HOME_LANGUAGE, partner: PARTNER_LANGUAGES[0]!, speechOutput: true });
  if (kind === 'stop-connecting') {
    await engine.stop();
  } else {
    await advance(clock, 300);
    if (kind !== 'stop-mic-pending') await started;
    if (kind !== 'bad-key') {
      mic.feed(clock, () => tone(1600, 3000));
      const en = server.latest('en');
      en?.output('Hello.', 'en');
      en?.audio(tone(6000, 9000));
      await advance(clock, 2000);
      if (kind === 'drop-and-stop') for (const s of server.sockets) if (s.readyState === 1) s.drop(1006);
      if (kind === 'goaway-and-stop') for (const s of server.sockets) if (s.readyState === 1) s.push({ goAway: { timeLeft: '50s' } });
      await advance(clock, 40);
    }
    await engine.stop();
    ended = true;
  }
  ended = true;
  // Anything the engine left behind fires here.
  server.latest('en')?.output('late', 'en');
  mic.emit(tone(1600, 3000));
  const pendingNow = clock.pendingTimers;
  await advance(clock, 1000);
  const entry = (report[kind] ??= { cycles: 0, maxTimers: 0, maxMicListeners: 0, maxPlayerListeners: 0, openSockets: 0, lateEvents: 0 });
  entry.cycles += 1;
  entry.maxTimers = Math.max(entry.maxTimers, pendingNow);
  entry.maxMicListeners = Math.max(entry.maxMicListeners, mic.listenerCount);
  entry.maxPlayerListeners = Math.max(entry.maxPlayerListeners, playerListeners());
  entry.openSockets = server.sockets.filter((s) => s.readyState !== 3).length;
  entry.lateEvents += late;
}
console.log('per kind of cycle, worst case seen right after stop()/error:');
for (const [kind, r] of Object.entries(report)) console.log(`  ${kind.padEnd(17)} ${JSON.stringify(r)}`);
console.log(`after all 60 cycles: pending timers ${clock.pendingTimers}, mic listeners ${mic.listenerCount}, player listeners ${playerListeners()}, sockets not closed ${server.sockets.filter((s) => s.readyState !== 3).length} of ${server.sockets.length}`);
await advance(clock, 31_000, 1000);
console.log(`31 s later: pending timers ${clock.pendingTimers}`);
process.exit(0);
