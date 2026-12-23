/**
 * How much of a person's speech the Live engine replaces with silence in two-way mode with
 * speech output on (half-duplex, D-006/D-007), using the real fixture WAVs as the microphone.
 * Offline: fake Live server, real gate (500 ms tail), real engine, manual clock.
 *
 *   npx tsx verification/audit/repro/live-speech-erased.mts
 *
 * The fake server behaves like the measured model (docs/gemini-notes.md 1.8): for each spoken
 * segment, the session targeting the other language starts sending translated speech 1.5 s
 * after the segment starts and keeps sending a 250 ms part every 250 ms until 2 s after it
 * ends. The engine holds that audio until it hears a pause, plays it, and closes the gate.
 * Printed per segment: speech frames sent as real audio vs replaced by zeros.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { EngineDeps, GeminiService, ModelConfig } from '../../../src/contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../../src/config/languages';
import { createHalfDuplexGateImpl } from '../../../src/audio/gate';
import { ManualClock } from '../../../src/live/clock';
import { createLiveEngineWith } from '../../../src/live/engine';
import { rmsOf } from '../../../src/live/pcm';
import { FAKE_KEY, FakeMic, FakePlayer, FakeServer, FakeSpeech, FakeWakeLock, advance, tone } from '../../../tests/unit/live/fakes';

const ROOT = resolve(import.meta.dirname, '../../..');
const MODELS: ModelConfig = { apiVersion: 'v1beta', liveTranslate: 'gemini-4-live-translate', text: 't', vision: 'v', audio: 'a', judge: 'j', thinking: {} };

interface Segment { language: string; startSec: number; endSec: number }
interface Fixture { id: string; file: string; segments: Segment[] }
const manifest = JSON.parse(readFileSync(resolve(ROOT, 'tests/fixtures/audio/manifest.json'), 'utf8')) as { fixtures: Fixture[] };

/** PCM16 samples of a WAV file, walking the RIFF chunks (afconvert pads before `data`). */
function wav(file: string): Int16Array {
  const bytes = readFileSync(resolve(ROOT, 'tests/fixtures/audio', file));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const size = view.getUint32(offset + 4, true);
    if (id === 'data') {
      const out = new Int16Array(Math.floor(size / 2));
      for (let i = 0; i < out.length; i++) out[i] = view.getInt16(offset + 8 + i * 2, true);
      return out;
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error(`no data chunk in ${file}`);
}

async function run(fixtureId: string) {
  const fixture = manifest.fixtures.find((f) => f.id === fixtureId)!;
  const samples = wav(fixture.file);
  const clock = new ManualClock();
  const server = new FakeServer(clock);
  // Like the real API: a bookkeeping message about once a second, so the stall watchdog stays quiet.
  server.onSetup = (socket) => {
    clock.setTimeout(() => {
      socket.setupComplete();
      const tick = () => {
        if (socket.readyState !== 1) return;
        socket.push({ usageMetadata: { totalTokenCount: 50 } });
        clock.setTimeout(tick, 1000);
      };
      clock.setTimeout(tick, 1000);
    }, 50);
  };
  const mic = new FakeMic();
  const player = new FakePlayer(clock);
  const deps: EngineDeps = {
    mic,
    player,
    speech: new FakeSpeech(),
    gate: createHalfDuplexGateImpl({ tailMs: 500, timers: clock }),
    wakeLock: new FakeWakeLock(),
    gemini: {} as GeminiService,
    apiKey: FAKE_KEY,
    models: MODELS,
  };
  const engine = createLiveEngineWith(deps, { clock, WebSocketImpl: server.Impl });
  const started = engine.start({ mode: 'two-way', direction: 'auto', home: HOME_LANGUAGE, partner: PARTNER_LANGUAGES[0]!, speechOutput: true });
  await advance(clock, 200);
  await started;

  // The microphone plays the fixture, frame by frame, then silence.
  const t0 = clock.now() + 100;
  const frames = Math.ceil(samples.length / 1600) + 80;
  for (let k = 0; k < frames; k++) {
    clock.setTimeout(() => {
      const frame = new Int16Array(1600);
      frame.set(samples.subarray(k * 1600, (k + 1) * 1600));
      mic.emit(frame);
    }, 100 + k * 100);
  }
  // The fake model: the session targeting the other language translates only the speech it
  // actually received (non-zero frames inside the segment). Translated speech starts 1.5 s after
  // the first real frame and continues until 2 s after the last one, a 250 ms part every 250 ms.
  for (const segment of fixture.segments) {
    const target = segment.language === 'ja' ? 'en' : 'ja';
    const startT = t0 + segment.startSec * 1000;
    const endT = t0 + segment.endSec * 1000;
    const realFrames = () =>
      (server.latest(target)?.frames ?? []).filter((f) => !f.zero && f.t >= startT && f.t <= endT + 100);
    let begun = false;
    const watch = () => {
      const got = realFrames();
      if (!begun && got.length > 0) {
        begun = true;
        const firstT = got[0]!.t;
        clock.setTimeout(() => {
          server.latest(target)?.input(`source ${segment.startSec}`, segment.language);
          server.latest(target)?.output(`translation ${segment.startSec}.`, target);
          const produce = () => {
            const last = realFrames().pop()?.t ?? firstT;
            if (clock.now() > Math.max(last, firstT) + 2000 && clock.now() > endT) return;
            server.latest(target)?.audio(tone(6000, 6000));
            clock.setTimeout(produce, 250);
          };
          produce();
        }, firstT + 1500 - clock.now());
      }
      if (!begun && clock.now() <= endT + 200) clock.setTimeout(watch, 100);
    };
    clock.setTimeout(watch, startT - clock.now());
  }
  await advance(clock, frames * 100 + 2000);

  const ja = server.latest("ja")!;
  if (process.env.DEBUG_ERASED) console.log("sockets", server.sockets.map((s) => `${s.target}:${s.frames.length}:${s.readyState}`).join(" "), "first frame t-t0", ja.frames[0] ? ja.frames[0].t - t0 : null);
  console.log(`${fixture.id}: ${(samples.length / 16000).toFixed(1)} s of audio; app played ${Math.round(player.played.reduce((s, p) => s + p.end - p.start, 0) / 100) / 10} s`);
  for (const segment of fixture.segments) {
    let speech = 0;
    let zeroed = 0;
    let firstZeroAt: number | null = null;
    for (const frame of ja.frames) {
      const k = Math.round((frame.t - t0) / 100);
      const sec = k * 0.1;
      if (sec < segment.startSec || sec > segment.endSec) continue;
      const original = samples.subarray(k * 1600, (k + 1) * 1600);
      if (rmsOf(original) < 300) continue; // a pause in the recording itself
      speech += 1;
      if (frame.zero) {
        zeroed += 1;
        firstZeroAt ??= sec;
      }
    }
    console.log(
      `  ${segment.language} ${segment.startSec.toFixed(1)}-${segment.endSec.toFixed(1)} s: ${speech} speech frames, ${zeroed} replaced by silence (${Math.round((zeroed / Math.max(1, speech)) * 100)}%)${firstZeroAt !== null ? `, first at ${firstZeroAt.toFixed(1)} s` : ''}`,
    );
  }
  await engine.stop();
}

for (const id of ['ja-long', 'en-long', 'dialogue-1', 'dialogue-2', 'dialogue-3']) await run(id);
process.exit(0);
