/**
 * AT-6, Live engine: half-duplex proofs. No network: the real engine and coordinator run
 * against a fake Live server, a fake microphone that also hears whatever the fake player
 * plays, and a gate that follows the HalfDuplexGate contract with a tail.
 *
 * The fake server "translates" any burst of non-silent audio it receives: in the session
 * targeting X, speech in another language gets an input transcript, a translation and
 * translated audio (in language X); speech in X gets an own-language transcript only. It also
 * streams silent audio parts all the time, as the real API does. If microphone audio leaked
 * while the app was speaking, the other session would translate the app's own voice and
 * the conversation would loop.
 */
import { describe, expect, it } from 'vitest';
import type { EngineDeps, EngineEvent, GeminiService, HalfDuplexGate, ModelConfig } from '../../src/contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../src/config/languages';
import { ManualClock } from '../../src/live/clock';
import { createLiveEngineWith } from '../../src/live/engine';
import {
  FAKE_KEY,
  FakeGate,
  FakeMic,
  FakePlayer,
  FakeServer,
  FakeSpeech,
  FakeWakeLock,
  advance,
  tone,
  type FakeSocket,
} from '../unit/live/fakes';

const MODELS: ModelConfig = {
  apiVersion: 'v1beta',
  liveTranslate: 'gemini-4-live-translate',
  text: 't',
  vision: 'v',
  audio: 'a',
  judge: 'j',
  thinking: {},
};
const HOME = HOME_LANGUAGE.code;
const PARTNER = PARTNER_LANGUAGES[0]!.code;
const TAIL_MS = 400;

/** Sample levels stand for languages: people speak at 3000 (home) and 5000 (partner); translated audio is 3500 or 5500. */
const SPEECH_LEVEL: Record<string, number> = { [HOME]: 3000, [PARTNER]: 5000 };
const TRANSLATION_LEVEL: Record<string, number> = { [HOME]: 3500, [PARTNER]: 5500 };
const languageOf = (level: number) => (level >= 5000 ? PARTNER : HOME);

interface Utterance {
  language: string;
  from: number;
  to: number;
}

/** The fake server's behaviour, attached to every socket. */
function translatingServer(clock: ManualClock, server: FakeServer) {
  let utteranceCount = 0;
  const state = new Map<FakeSocket, { start: number; frames: number; level: number; producing: boolean } | null>();
  const silentPart = new Int16Array(6000);

  server.onSetup = (socket) => {
    clock.setTimeout(() => {
      socket.setupComplete();
      // Silent audio parts, all the time, as the real API streams them.
      const stream = () => {
        if (socket.readyState !== 1) return;
        socket.audio(silentPart);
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
        const burst = { start: frame.t, frames: 0, level, producing: false };
        state.set(socket, burst);
        const n = ++utteranceCount;
        const language = languageOf(level);
        // While the person is still talking, the transcript and the translation start.
        clock.setTimeout(() => {
          socket.input(`utterance ${n}`, language);
          if (language === target) return; // own language: transcript only, silent audio
          socket.output(`translation ${n}`, target);
          burst.producing = true;
          let producedMs = 0;
          const produce = () => {
            if (socket.readyState !== 1) return;
            const speaking = state.get(socket) === burst;
            if (!speaking && producedMs >= burst.frames * 100) return;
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

function scenario(options: { gate?: (clock: ManualClock) => HalfDuplexGate; stall?: [number, number] } = {}) {
  const clock = new ManualClock();
  const server = new FakeServer(clock);
  translatingServer(clock, server);
  const mic = new FakeMic();
  const player = new FakePlayer(clock);
  const gate = options.gate ? options.gate(clock) : new FakeGate(clock, TAIL_MS);
  const deps: EngineDeps = {
    mic,
    player,
    speech: new FakeSpeech(),
    gate,
    wakeLock: new FakeWakeLock(),
    gemini: {} as GeminiService,
    apiKey: FAKE_KEY,
    models: MODELS,
  };
  const engine = createLiveEngineWith(deps, { clock, WebSocketImpl: server.Impl });
  const events: EngineEvent[] = [];
  engine.onEvent((event) => events.push(event));
  const utterances: Utterance[] = [];
  return { clock, server, mic, player, gate, engine, events, utterances, stall: options.stall };
}

type Scenario = ReturnType<typeof scenario>;

/** Four turns, alternating languages, each 2 to 2.5 s, with time for the translation to play. */
async function converse(s: Scenario, turns = 4) {
  const started = s.engine.start({ mode: 'two-way', direction: 'auto', home: HOME_LANGUAGE, partner: PARTNER_LANGUAGES[0]!, speechOutput: true });
  await advance(s.clock, 200);
  await started;
  const t0 = s.clock.now();
  for (let i = 0; i < turns; i++) {
    const from = t0 + 1000 + i * 8000;
    s.utterances.push({ language: i % 2 === 0 ? HOME : PARTNER, from, to: from + 2000 + (i % 2) * 500 });
  }
  // What the microphone hears: the person talking, plus whatever the phone is playing.
  s.mic.feed(
    s.clock,
    (t) => {
      const person = s.utterances.find((u) => u.from <= t && t < u.to);
      const personLevel = person ? (SPEECH_LEVEL[person.language] ?? 0) : 0;
      const leak = Math.max(s.player.levelAt(t - 99), s.player.levelAt(t - 50), s.player.levelAt(t - 1));
      return tone(1600, Math.max(personLevel, leak));
    },
    (t) => (s.stall ? t >= t0 + s.stall[0] && t < t0 + s.stall[1] : false),
  );
  await advance(s.clock, turns * 8000 + 6000);
  return t0;
}

const rowsOf = (events: EngineEvent[]) => {
  const byId = new Map<string, Extract<EngineEvent, { type: 'row' }>['row']>();
  for (const event of events) if (event.type === 'row') byId.set(event.row.id, event.row);
  return [...byId.values()];
};

/** [from, to) intervals during which the phone was playing, merged, each extended by the gate tail. */
function playbackWindows(player: FakePlayer, tail: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const { start, end } of [...player.played].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end + tail);
    else out.push([start, end + tail]);
  }
  return out;
}

describe('AT-6 half-duplex, Live engine', () => {
  it('(1) sends only zero-filled frames to every session while the player plays and during the tail, and real frames afterwards', async () => {
    const s = scenario();
    await converse(s);
    const windows = playbackWindows(s.player, TAIL_MS);
    expect(windows.length).toBeGreaterThanOrEqual(4); // every translation was spoken
    const sockets = s.server.sockets.filter((socket) => socket.target);
    expect(sockets).toHaveLength(2);
    let checked = 0;
    for (const socket of sockets) {
      for (const frame of socket.frames) {
        const during = windows.some(([from, to]) => frame.t > from && frame.t < to);
        if (!during) continue;
        checked += 1;
        expect(frame.zero, `${socket.target} frame at ${frame.t} during playback`).toBe(true);
      }
      // Real frames resume after each playback window: the next person is heard.
      for (const [, to] of windows.slice(0, -1)) {
        expect(socket.frames.some((frame) => frame.t >= to && !frame.zero)).toBe(true);
      }
    }
    expect(checked).toBeGreaterThan(40);
    expect(s.player.played.length).toBeGreaterThan(0);
  });

  it('(2) feeding the app its own output does not start a loop: one row per real utterance', async () => {
    const s = scenario();
    await converse(s);
    const rows = rowsOf(s.events);
    expect(rows).toHaveLength(s.utterances.length);
    expect(rows.map((row) => `${row.sourceLanguage}->${row.targetLanguage}`)).toEqual(
      s.utterances.map((u) => `${u.language}->${u.language === HOME ? PARTNER : HOME}`),
    );
    // The server never received non-silent audio while the phone was speaking or in the tail.
    const windows = playbackWindows(s.player, TAIL_MS);
    for (const socket of s.server.sockets) {
      const leaked = socket.frames.filter((frame) => !frame.zero && windows.some(([from, to]) => frame.t > from && frame.t < to));
      expect(leaked).toEqual([]);
      // And every non-silent frame it did receive was a person speaking.
      for (const frame of socket.frames.filter((f) => !f.zero)) {
        expect(s.utterances.some((u) => frame.t >= u.from && frame.t <= u.to + 100)).toBe(true);
      }
    }
  });

  it('control: with a gate that never closes, the same setup does loop', async () => {
    const neverBlocks: HalfDuplexGate = {
      blocked: false,
      setPlaying: () => undefined,
      onChange: () => () => undefined,
      reset: () => undefined,
    };
    const s = scenario({ gate: () => neverBlocks });
    await converse(s, 2);
    expect(rowsOf(s.events).length).toBeGreaterThan(s.utterances.length);
  });

  it('(3) never stops sending frames while running, including during playback and a microphone stall', async () => {
    const s = scenario({ stall: [12_000, 14_500] });
    const t0 = await converse(s);
    const windows = playbackWindows(s.player, 0);
    const stallFrom = t0 + 12_000;
    for (const socket of s.server.sockets.filter((x) => x.target)) {
      const frames = socket.frames.filter((f) => f.t >= t0);
      const gaps = frames.slice(1).map((f, i) => ({ at: frames[i]!.t, gap: f.t - frames[i]!.t }));
      // While the microphone delivers (playback included), a frame every 100 ms: no gap over 250 ms.
      const outsideStall = gaps.filter(({ at }) => at < stallFrom - 100 || at > stallFrom + 700);
      expect(Math.max(...outsideStall.map((g) => g.gap))).toBeLessThanOrEqual(250);
      // When it stalls, silence starts within about 600 ms (not sooner, so jitter never puts
      // silence inside a word: audit L-07) and then flows every 100 ms.
      expect(Math.max(...gaps.map((g) => g.gap))).toBeLessThanOrEqual(600);
      const duringPlayback = frames.filter((f) => windows.some(([from, to]) => f.t > from && f.t < to));
      expect(duringPlayback.length).toBeGreaterThan(20);
      const duringStall = frames.filter((f) => f.t > t0 + 12_700 && f.t < t0 + 14_400);
      expect(duringStall.length).toBeGreaterThanOrEqual(15);
      expect(duringStall.every((f) => f.zero)).toBe(true);
    }
    await s.engine.stop();
  });
});
