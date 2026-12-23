/**
 * Live half-duplex, re-run with the REAL gate (src/audio/gate.ts, 500 ms tail) instead of the
 * FakeGate used by tests/at6/live.test.ts, plus situations that test file does not cover.
 * Offline: fake Live server, fake microphone that hears the fake player, manual clock.
 *
 *   npx tsx verification/audit/repro/live-halfduplex.mts
 *
 * For each scenario: how many frames that reached a session during playback (or its 500 ms
 * tail) were not zero-filled ("leaked"), and how many rows the run produced vs utterances spoken.
 */
import type { ConversationEngine, EngineDeps, EngineEvent, GeminiService, ModelConfig } from '../../../src/contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../../src/config/languages';
import { createHalfDuplexGateImpl, DEFAULT_TAIL_MS } from '../../../src/audio/gate';
import { ManualClock } from '../../../src/live/clock';
import { createLiveEngineWith } from '../../../src/live/engine';
import { FAKE_KEY, FakeMic, FakePlayer, FakeServer, FakeSpeech, FakeWakeLock, advance, tone, type FakeSocket } from '../../../tests/unit/live/fakes';

const MODELS: ModelConfig = { apiVersion: 'v1beta', liveTranslate: 'gemini-4-live-translate', text: 't', vision: 'v', audio: 'a', judge: 'j', thinking: {} };
const HOME = HOME_LANGUAGE.code;
const PARTNER = PARTNER_LANGUAGES[0]!.code;
const SPEECH_LEVEL: Record<string, number> = { [HOME]: 3000, [PARTNER]: 5000 };
const TRANSLATION_LEVEL: Record<string, number> = { [HOME]: 3500, [PARTNER]: 5500 };
const languageOf = (level: number) => (level >= 5000 ? PARTNER : HOME);

/** Same fake server as tests/at6/live.test.ts, with an optional pause inside each translation. */
function translatingServer(clock: ManualClock, server: FakeServer, pauseAfterMs: number | null, pauseMs: number, singleStream: boolean) {
  let utteranceCount = 0;
  // singleStream: like the real API, one audio stream per session (silent parts only when not speaking).
  // The AT-6 fake sends silent parts AND speech parts every 250 ms, so its player gets twice real time.
  const speakingUntil = new Map<FakeSocket, number>();
  const state = new Map<FakeSocket, { frames: number } | null>();
  const silentPart = new Int16Array(6000);
  server.onSetup = (socket) => {
    clock.setTimeout(() => {
      socket.setupComplete();
      const stream = () => {
        if (socket.readyState !== 1) return;
        if (!singleStream || clock.now() >= (speakingUntil.get(socket) ?? 0)) socket.audio(silentPart);
        clock.setTimeout(stream, 250);
      };
      clock.setTimeout(stream, 250);
    }, 50);
  };
  server.onFrame = (socket, frame) => {
    const target = socket.target ?? '';
    const level = Math.max(...frame.samples);
    const current = state.get(socket) ?? null;
    if (!frame.zero) {
      if (!current) {
        const burst = { frames: 0 };
        state.set(socket, burst);
        const n = ++utteranceCount;
        const language = languageOf(level);
        clock.setTimeout(() => {
          socket.input(`utterance ${n}`, language);
          if (language === target) return;
          socket.output(`translation ${n}`, target);
          let producedMs = 0;
          let paused = false;
          const produce = () => {
            if (socket.readyState !== 1) return;
            const speaking = state.get(socket) === burst;
            if (!speaking && producedMs >= burst.frames * 100) return;
            if (pauseAfterMs !== null && !paused && producedMs >= pauseAfterMs) {
              paused = true; // the model pauses between two phrases of one translation
              clock.setTimeout(produce, pauseMs);
              return;
            }
            speakingUntil.set(socket, clock.now() + 260);
            socket.audio(tone(6000, TRANSLATION_LEVEL[target] ?? 1));
            producedMs += 250;
            clock.setTimeout(produce, 250);
          };
          produce();
        }, 1200);
      }
      const active = state.get(socket);
      if (active) active.frames += 1;
    } else if (current) {
      state.set(socket, null);
    }
  };
}

interface Options {
  name: string;
  mode?: 'two-way' | 'listen';
  pauseAfterMs?: number | null;
  pauseMs?: number;
  /** ms after t0 at which something happens to the run. */
  at?: number;
  action?: 'drop-sockets' | 'force-direction' | 'restart' | 'goAway';
  turns?: number;
  singleStream?: boolean;
}

async function scenario(o: Options) {
  const clock = new ManualClock();
  const server = new FakeServer(clock);
  translatingServer(clock, server, o.pauseAfterMs ?? null, o.pauseMs ?? 0, o.singleStream ?? false);
  const mic = new FakeMic();
  const player = new FakePlayer(clock);
  const makeEngine = () => {
    const deps: EngineDeps = {
      mic,
      player,
      speech: new FakeSpeech(),
      gate: createHalfDuplexGateImpl({ tailMs: DEFAULT_TAIL_MS, timers: clock }),
      wakeLock: new FakeWakeLock(),
      gemini: {} as GeminiService,
      apiKey: FAKE_KEY,
      models: MODELS,
    };
    return createLiveEngineWith(deps, { clock, WebSocketImpl: server.Impl });
  };
  const events: Array<{ engine: number; event: EngineEvent }> = [];
  let engineNo = 1;
  const mode = o.mode ?? 'two-way';
  const startOptions = { mode, direction: mode === 'listen' ? ('to-home' as const) : ('auto' as const), home: HOME_LANGUAGE, partner: PARTNER_LANGUAGES[0]!, speechOutput: true };
  let engine: ConversationEngine = makeEngine();
  engine.onEvent((event) => events.push({ engine: 1, event }));
  const started = engine.start(startOptions);
  await advance(clock, 200);
  await started;
  const t0 = clock.now();
  const turns = o.turns ?? 4;
  const utterances = Array.from({ length: turns }, (_, i) => {
    const from = t0 + 1000 + i * 8000;
    const language = mode === 'listen' ? PARTNER : i % 2 === 0 ? HOME : PARTNER;
    return { language, from, to: from + 2000 + (i % 2) * 500 };
  });
  const source = (t: number) => {
    const person = utterances.find((u) => u.from <= t && t < u.to);
    const personLevel = person ? (SPEECH_LEVEL[person.language] ?? 0) : 0;
    const leak = Math.max(player.levelAt(t - 99), player.levelAt(t - 50), player.levelAt(t - 1));
    return tone(1600, Math.max(personLevel, leak));
  };
  mic.feed(clock, source);
  const end = turns * 8000 + 6000;
  if (o.at !== undefined && o.action) {
    await advance(clock, o.at);
    if (o.action === 'drop-sockets') for (const s of server.sockets) if (s.readyState === 1) s.drop(1006);
    if (o.action === 'goAway') for (const s of server.sockets) if (s.readyState === 1) s.push({ goAway: { timeLeft: '50s' } });
    if (o.action === 'force-direction') engine.setDirection('to-partner');
    if (o.action === 'restart') {
      await engine.stop();
      engine = makeEngine();
      const no = ++engineNo;
      engine.onEvent((event) => events.push({ engine: no, event }));
      const again = engine.start(startOptions);
      mic.feed(clock, source); // the fake microphone stops feeding on stop()
      await advance(clock, 200);
      await again;
    }
    await advance(clock, end - (clock.now() - t0));
  } else {
    await advance(clock, end);
  }
  // Windows: what the player actually played, each extended by the real tail.
  const windows: Array<[number, number]> = [];
  for (const { start, end: e } of [...player.played].sort((a, b) => a.start - b.start)) {
    const last = windows[windows.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], e + DEFAULT_TAIL_MS);
    else windows.push([start, e + DEFAULT_TAIL_MS]);
  }
  let during = 0;
  let leaked = 0;
  for (const socket of server.sockets) {
    for (const frame of socket.frames) {
      if (!windows.some(([a, b]) => frame.t > a && frame.t < b)) continue;
      during += 1;
      if (!frame.zero) leaked += 1;
    }
  }
  const rows = new Map<string, unknown>();
  for (const { engine: n, event: e } of events) if (e.type === 'row') rows.set(`${n}:${e.row.id}`, e.row);
  // Gaps between playback windows shorter than a few seconds: the gate opened inside one translation.
  const gaps = windows.slice(1).map((w, i) => w[0] - windows[i]![1] + DEFAULT_TAIL_MS);
  const playedMs = player.played.reduce((s, p) => s + (p.end - p.start), 0);
  console.log(
    `${o.name.padEnd(58)} playback windows ${String(windows.length).padStart(2)}, played ${String(Math.round(playedMs)).padStart(5)} ms, frames in windows ${String(during).padStart(4)}, LEAKED ${String(leaked).padStart(3)}, rows ${rows.size} for ${turns} utterances; silent gaps between windows (ms) ${gaps.map(Math.round).join(',')}`,
  );
  if (o.pauseAfterMs != null) {
    const spans = player.played.map((p) => `${Math.round(p.start - t0)}-${Math.round(p.end - t0)}`).slice(0, 14);
    console.log(`   first played chunks (ms from t0): ${spans.join(' ')}`);
  }
  await engine.stop();
}

await scenario({ name: 'two-way, real gate (tests/at6/live.test.ts (1)/(2) setup)' });
await scenario({ name: 'two-way, one audio stream per session (as the real API)', singleStream: true });
await scenario({ name: 'two-way, one stream, 1.5 s pause inside each translation', singleStream: true, pauseAfterMs: 1750, pauseMs: 1500 });
await scenario({ name: 'two-way, one stream, 3 s pause inside each translation', singleStream: true, pauseAfterMs: 1750, pauseMs: 3000 });
await scenario({ name: 'two-way, both sockets dropped (1006) mid-playback', at: 4200, action: 'drop-sockets' });
await scenario({ name: 'two-way, goAway on both sessions mid-playback', at: 4200, action: 'goAway' });
await scenario({ name: 'two-way, direction forced to-partner mid-playback', at: 4200, action: 'force-direction' });
await scenario({ name: 'two-way, Stop then Start (new engine, new gate) mid-playback', at: 4200, action: 'restart' });
await scenario({ name: 'listen mode, speech output on (D-008: no gate by design)', mode: 'listen' });
process.exit(0);
