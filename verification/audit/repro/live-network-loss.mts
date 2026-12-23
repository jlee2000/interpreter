/**
 * How long a Live run survives a network outage. Offline: fake server, manual clock.
 *
 *   npx tsx verification/audit/repro/live-network-loss.mts
 *
 * A healthy two-way run (20 s), then the network goes away: both sockets drop with 1006 and
 * every new connection fails at once (as a WebSocket does with no route to the host). The
 * network comes back `outageMs` later. Prints when the engine gave up and with which error.
 * The controller turns `live-unavailable` into a fallback to the Standard engine (auto mode).
 */
import type { EngineDeps, EngineEvent, GeminiService, ModelConfig } from '../../../src/contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../../src/config/languages';
import { ManualClock } from '../../../src/live/clock';
import { createLiveEngineWith } from '../../../src/live/engine';
import { FAKE_KEY, FakeGate, FakeMic, FakePlayer, FakeServer, FakeSpeech, FakeWakeLock, advance, tone } from '../../../tests/unit/live/fakes';

const MODELS: ModelConfig = { apiVersion: 'v1beta', liveTranslate: 'gemini-4-live-translate', text: 't', vision: 'v', audio: 'a', judge: 'j', thinking: {} };

async function outage(outageMs: number, failFastMs: number) {
  const clock = new ManualClock();
  const server = new FakeServer(clock);
  const mic = new FakeMic();
  const deps: EngineDeps = {
    mic,
    player: new FakePlayer(clock),
    speech: new FakeSpeech(),
    gate: new FakeGate(clock, 500),
    wakeLock: new FakeWakeLock(),
    gemini: {} as GeminiService,
    apiKey: FAKE_KEY,
    models: MODELS,
  };
  const engine = createLiveEngineWith(deps, { clock, WebSocketImpl: server.Impl });
  const events: Array<{ t: number; event: EngineEvent }> = [];
  engine.onEvent((event) => events.push({ t: clock.now(), event }));
  const started = engine.start({ mode: 'two-way', direction: 'auto', home: HOME_LANGUAGE, partner: PARTNER_LANGUAGES[0]!, speechOutput: true });
  await advance(clock, 200);
  await started;
  mic.feed(clock, () => tone(1600, 0));
  await advance(clock, 20_000);

  const down = clock.now();
  let online = false;
  server.onConnect = (socket) => {
    if (online) return false; // normal handshake
    clock.setTimeout(() => socket.drop(1006, ''), failFastMs);
    return true;
  };
  clock.setTimeout(() => (online = true), outageMs);
  for (const socket of server.sockets) if (socket.readyState === 1) socket.drop(1006, '');
  await advance(clock, 30_000);

  const error = events.find((e) => e.event.type === 'error');
  const attempts = server.sockets.length - 2;
  const statuses = events.filter((e) => e.t >= down && e.event.type === 'status').map((e) => (e.event as { status: string }).status);
  console.log(
    `outage ${String(outageMs).padStart(5)} ms, each attempt fails after ${failFastMs} ms: ` +
      (error
        ? `gave up ${error.t - down} ms after the drop with ${JSON.stringify({ kind: (error.event as { error: { kind: string } }).error.kind, message: (error.event as { error: { message: string } }).error.message })}`
        : 'still running, recovered') +
      `; ${attempts} new sockets; statuses ${statuses.join(' > ')}`,
  );
  await engine.stop();
}

for (const [outageMs, failMs] of [
  [1000, 20],
  [2000, 20],
  [3000, 20],
  [10_000, 20],
  [10_000, 2000],
] as const) {
  await outage(outageMs, failMs);
}
process.exit(0);
