/**
 * What the Live engine sends when microphone frames arrive late while its timers keep running
 * (frames held up between the capture worklet and the engine), offline.
 *
 *   npx tsx verification/audit/repro/live-jitter.mts            (DEBUG_JITTER=1 prints times)
 *
 * Frames are due every 100 ms. Frames due during a `lateMs` stretch arrive together at its end,
 * in order. Prints the sequence the partner-target session received: R = real frame,
 * Z = zero-filled frame inserted by the engine's stall keepalive (stallMs 200).
 */
import type { EngineDeps, GeminiService, ModelConfig } from '../../../src/contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../../src/config/languages';
import { ManualClock } from '../../../src/live/clock';
import { createLiveEngineWith } from '../../../src/live/engine';
import { FAKE_KEY, FakeGate, FakeMic, FakePlayer, FakeServer, FakeSpeech, FakeWakeLock, advance, tone } from '../../../tests/unit/live/fakes';

const MODELS: ModelConfig = { apiVersion: 'v1beta', liveTranslate: 'gemini-4-live-translate', text: 't', vision: 'v', audio: 'a', judge: 'j', thinking: {} };

for (const lateMs of [50, 90, 120, 180, 300]) {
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
  const started = engine.start({ mode: 'two-way', direction: 'auto', home: HOME_LANGUAGE, partner: PARTNER_LANGUAGES[0]!, speechOutput: true });
  await advance(clock, 200, 10);
  await started;
  const t0 = clock.now();
  const speech = tone(1600, 3000);
  for (let k = 0; k < 12; k++) {
    // The main thread is busy from t0+550 for `lateMs`: frames due then arrive together at its end.
    const due = t0 + 100 * (k + 1);
    const blockEnd = t0 + 550 + lateMs;
    const at = due > t0 + 550 && due < blockEnd ? blockEnd + k : due;
    clock.setTimeout(() => mic.emit(speech), at - clock.now());
  }
  await advance(clock, 1400, 10);
  const ja = server.latest('ja')!;
  const seq = ja.frames.filter((f) => f.t > t0 && f.t <= t0 + 1300).map((f) => (f.zero ? 'Z' : 'R')).join('');
  if (process.env.DEBUG_JITTER) console.log(ja.frames.filter((f) => f.t > t0 && f.t <= t0 + 1300).map((f) => `${f.t - t0}${f.zero ? "Z" : "R"}`).join(" "));
  const holes = (seq.match(/RZ+R/g) ?? []).length;
  console.log(`frames held up ${String(lateMs).padStart(3)} ms: session received ${seq}  (${holes} silent hole(s) inside speech, ${seq.length} frames for 1.2 s of audio)`);
  await engine.stop();
}
process.exit(0);
