// AT-6: half-duplex proof for the Standard engine.
//
// The real Standard engine, the real VAD and the real gate run against a simulated room:
// a fake microphone delivers a 100 ms frame every 100 ms of (fake) time, and a fake speaker
// plays each translation for a while. Whenever the speaker plays, and for the gate's tail
// after it stops, the microphone hears the app's own voice: loud speech-like audio whose
// every sample carries the tag ECHO in its low three bits. People speaking carry other tags.
// The window is computed from the fake speaker's own record, not from the gate, so the
// test checks the gate rather than trusting it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HalfDuplexGate, VadSegmenter } from '../../src/contracts';
import { createHalfDuplexGate, createSpeechOutput, createVadSegmenter, DEFAULT_TAIL_MS } from '../../src/audio';
import { createStandardEngine } from '../../src/engines/standard';
import { FRAME, pcmOfWav, speechLike, tagOf } from '../unit/audio/helpers/signals';
import { harness, startOptions, type Harness } from '../unit/standard/fakes';

const ECHO = 5;
const FRAME_MS = 100;
/** Frames arrive off the round numbers, so no frame lands exactly on a timer boundary. */
const FRAME_PHASE_MS = 37;
const SPEECH_MS = 1530;

interface Turn {
  atMs: number;
  seconds: number;
  tag: number;
}

interface FrameRecord {
  atMs: number;
  inWindow: boolean;
  tag: number;
}

interface Outcome {
  h: Harness;
  frames: FrameRecord[];
  /** Every frame the engine passed to the VAD. */
  passedToVad: Int16Array[];
  /** The tags found in each WAV sent to translateUtterance, with sample counts. */
  sent: Array<Map<number, number>>;
  rows: number;
}

/** A gate that never blocks: the control experiment, to show the test would catch a leak. */
const openGate: HalfDuplexGate = {
  setPlaying: () => undefined,
  get blocked() {
    return false;
  },
  onChange: () => () => undefined,
  reset: () => undefined,
};

function tagsIn(pcm: Int16Array): Map<number, number> {
  const counts = new Map<number, number>();
  for (const sample of pcm) {
    if (sample === 0) continue;
    const tag = tagOf(sample);
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return counts;
}

async function simulate(options: { turns: Turn[]; durationMs: number; gate?: HalfDuplexGate; tailMs?: number }): Promise<Outcome> {
  const tailMs = options.tailMs ?? DEFAULT_TAIL_MS;
  const h = harness({ gate: options.gate ?? createHalfDuplexGate({ tailMs }) });
  h.speech.durationMs = () => SPEECH_MS;
  const sent: Array<Map<number, number>> = [];
  h.gemini.respond = (call, index) => {
    sent.push(tagsIn(pcmOfWav(call.wav)));
    // The model would happily transcribe the app's own voice: that is what makes a loop possible.
    return { isSpeech: true, detectedLanguage: index % 2 ? 'ja' : 'en', transcript: `heard ${index}`, translation: `said ${index}` };
  };

  const passedToVad: Int16Array[] = [];
  const spyVad = (vadOptions?: Parameters<typeof createVadSegmenter>[0]): VadSegmenter => {
    const vad = createVadSegmenter(vadOptions);
    return {
      ...vad,
      push(frame) {
        passedToVad.push(frame);
        vad.push(frame);
      },
      endTurn: () => vad.endTurn(),
      reset: () => vad.reset(),
      onUtterance: (listener) => vad.onUtterance(listener),
      onSpeakingChange: (listener) => vad.onSpeakingChange(listener),
    };
  };

  const engine = createStandardEngine(h.deps, { createVad: spyVad });
  let rows = 0;
  engine.onEvent((event) => {
    if (event.type === 'row') rows++;
  });
  await engine.start(startOptions({ mode: 'two-way', speechOutput: true }));

  const t0 = Date.now();
  const voices = options.turns.map((turn) => ({ ...turn, pcm: speechLike(turn.seconds, { seed: turn.tag * 11, tag: turn.tag }) }));
  const echo = speechLike(5, { seed: 99, tag: ECHO, level: 0.2 });
  let echoAt = 0;
  const frames: FrameRecord[] = [];

  const inWindow = (now: number): boolean => {
    if (h.speech.speaking) return true;
    // The tail after the last thing the speaker played.
    const ended = h.speech.spoken.map((s) => s.endedAt).filter((e): e is number => e !== null);
    const last = ended.length ? Math.max(...ended) - t0 : null;
    return last !== null && now < last + tailMs;
  };

  await vi.advanceTimersByTimeAsync(FRAME_PHASE_MS);
  const timer = setInterval(() => {
    const now = Date.now() - t0;
    const frame = new Int16Array(FRAME);
    let tag = 0;
    if (inWindow(now)) {
      // The app hears itself: loud, speech-like, tagged.
      for (let i = 0; i < FRAME; i++) frame[i] = echo[(echoAt + i) % echo.length] ?? ECHO;
      echoAt += FRAME;
      tag = ECHO;
    } else {
      // A person speaking, if one is: the 100 ms of their voice that ends now.
      const from = Math.round(((now - FRAME_MS) * 16000) / 1000);
      for (const voice of voices) {
        const offset = from - Math.round((voice.atMs * 16000) / 1000);
        for (let i = 0; i < FRAME; i++) {
          const sample = voice.pcm[offset + i];
          if (sample !== undefined && offset + i >= 0) {
            frame[i] = sample;
            tag = voice.tag;
          }
        }
      }
    }
    frames.push({ atMs: now, inWindow: tag === ECHO, tag });
    h.mic.push(frame);
  }, FRAME_MS);
  await vi.advanceTimersByTimeAsync(options.durationMs);
  clearInterval(timer);
  await engine.stop();
  return { h, frames, passedToVad, sent, rows };
}

const hasTag = (frames: Int16Array[], tag: number) => frames.some((frame) => frame.some((s) => s !== 0 && tagOf(s) === tag));

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('AT-6 Standard engine: no microphone audio during playback or its tail', () => {
  it('drops every frame delivered while the app speaks and during the tail; none reaches the VAD or the model', async () => {
    const outcome = await simulate({
      turns: [
        { atMs: 500, seconds: 1.5, tag: 2 },
        { atMs: 9000, seconds: 1.5, tag: 3 },
      ],
      durationMs: 20_000,
    });
    const windowFrames = outcome.frames.filter((f) => f.inWindow);
    // Non-vacuous: two translations were spoken, each for 1.53 s plus a 0.5 s tail.
    expect(outcome.h.speech.spoken).toHaveLength(2);
    expect(windowFrames.length).toBeGreaterThanOrEqual(2 * 19);
    // The proof: no tagged sample was passed on, and none was sent.
    expect(hasTag(outcome.passedToVad, ECHO)).toBe(false);
    for (const wav of outcome.sent) expect(wav.get(ECHO) ?? 0).toBe(0);
    // Every frame outside the window was passed on.
    expect(outcome.passedToVad.length).toBe(outcome.frames.length - windowFrames.length);
  });

  it('the window covers the whole tail: the gate opens only after the tail has passed', async () => {
    const outcome = await simulate({ turns: [{ atMs: 500, seconds: 1.5, tag: 2 }], durationMs: 8000 });
    const spoken = outcome.h.speech.spoken[0];
    expect(spoken?.endedAt).not.toBeNull();
    const windowFrames = outcome.frames.filter((f) => f.inWindow);
    const lastWindowFrame = Math.max(...windowFrames.map((f) => f.atMs));
    const firstWindowFrame = Math.min(...windowFrames.map((f) => f.atMs));
    expect(lastWindowFrame - firstWindowFrame).toBeGreaterThanOrEqual(SPEECH_MS + DEFAULT_TAIL_MS - 2 * FRAME_MS);
    expect(hasTag(outcome.passedToVad, ECHO)).toBe(false);
  });

  it('control: with a gate that never blocks, the same room does leak the app’s own voice to the model', async () => {
    const outcome = await simulate({ turns: [{ atMs: 500, seconds: 1.5, tag: 2 }], durationMs: 12_000, gate: openGate });
    expect(outcome.sent.some((wav) => (wav.get(ECHO) ?? 0) > 0)).toBe(true);
  });
});

describe('AT-6 Standard engine: hearing its own output does not start a loop', () => {
  it('one utterance gives exactly one translation call and one row, however long the room keeps going', async () => {
    const outcome = await simulate({ turns: [{ atMs: 500, seconds: 1.5, tag: 2 }], durationMs: 60_000 });
    expect(outcome.sent).toHaveLength(1);
    expect(outcome.rows).toBe(1);
    expect(outcome.h.speech.spoken).toHaveLength(1);
    expect(outcome.sent[0]?.get(2)).toBeGreaterThan(0);
  });

  it('several turns give exactly one call and one row each, each from its own speaker only', async () => {
    const outcome = await simulate({
      turns: [
        { atMs: 500, seconds: 1.5, tag: 2 },
        { atMs: 8000, seconds: 2, tag: 3 },
        { atMs: 16_000, seconds: 1, tag: 4 },
        { atMs: 24_000, seconds: 2.5, tag: 6 },
      ],
      durationMs: 45_000,
    });
    expect(outcome.sent).toHaveLength(4);
    expect(outcome.rows).toBe(4);
    expect(outcome.h.speech.spoken).toHaveLength(4);
    outcome.sent.forEach((wav, i) => {
      expect([...wav.keys()]).toEqual([[2, 3, 4, 6][i]]);
    });
  });

  it('control: with a gate that never blocks, the app translates itself again and again', async () => {
    const outcome = await simulate({ turns: [{ atMs: 500, seconds: 1.5, tag: 2 }], durationMs: 30_000, gate: openGate });
    expect(outcome.sent.length).toBeGreaterThanOrEqual(4);
  });
});

describe('AT-6 Standard engine: after the tail, new speech is translated normally', () => {
  it('speech that starts after the tail is sent whole, with nothing of the app’s voice in it', async () => {
    const outcome = await simulate({
      turns: [
        { atMs: 500, seconds: 1.5, tag: 2 },
        // The first translation ends at about 2.7 + 1.53 s = 4.2 s; its tail at 4.7 s. Speak at 5 s.
        { atMs: 5000, seconds: 2, tag: 3 },
      ],
      durationMs: 15_000,
    });
    expect(outcome.sent).toHaveLength(2);
    const second = outcome.sent[1];
    expect(second?.get(ECHO) ?? 0).toBe(0);
    // The whole second turn arrived: at least 95% of its samples (the rest are exact zeros in the signal).
    expect(second?.get(3) ?? 0).toBeGreaterThan(0.95 * 2 * 16000);
    expect(outcome.rows).toBe(2);
  });
});

describe('AT-6 Standard engine with the real speech output (A-03)', () => {
  it('a speech engine whose speaking flag lies cannot let the app’s voice through: the guard cancels the sound', async () => {
    // The browser engine reads `speaking: false` while it is audibly talking; only the real
    // SpeechOutput's guards stand between that and an open gate.
    let audibleUntil = 0;
    let audibleEnded: number | null = null;
    const lying = {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => [{ lang: 'en-US', name: 'v', voiceURI: 'v', localService: true, default: true }],
      addEventListener: () => undefined,
      speak(u: { volume?: number; onstart?: () => void; onend?: () => void }) {
        if (u.volume === 0) return; // the silent unlock primer makes no sound
        audibleUntil = Date.now() + 5000;
        setTimeout(() => u.onstart?.(), 50);
        setTimeout(() => {
          if (Date.now() >= audibleUntil && audibleUntil > 0) {
            audibleEnded = audibleUntil;
            u.onend?.();
          }
        }, 5000);
      },
      cancel() {
        if (Date.now() < audibleUntil) audibleEnded = Date.now();
        audibleUntil = 0;
      },
      resume: () => undefined,
    };
    const h = harness();
    const speech = createSpeechOutput({
      synth: lying as unknown as SpeechSynthesis,
      createUtterance: (text) => ({ text, lang: '', voice: null, rate: 1, pitch: 1, volume: 1 }) as unknown as SpeechSynthesisUtterance,
    });
    const deps = { ...h.deps, speech };
    const sent: Array<Map<number, number>> = [];
    h.gemini.respond = (call, index) => {
      sent.push(tagsIn(pcmOfWav(call.wav)));
      return { isSpeech: true, detectedLanguage: 'ja', transcript: `heard ${index}`, translation: `said ${index}` };
    };
    const engine = createStandardEngine(deps);
    await engine.start(startOptions({ mode: 'two-way', speechOutput: true }));

    const t0 = Date.now();
    const user = speechLike(1.5, { seed: 22, tag: 2 });
    const echo = speechLike(5, { seed: 99, tag: ECHO, level: 0.2 });
    let echoAt = 0;
    let echoFrames = 0;
    await vi.advanceTimersByTimeAsync(FRAME_PHASE_MS);
    const timer = setInterval(() => {
      const now = Date.now();
      // The room hears whatever is audible, plus the gate's tail of reverberation after it.
      const audible = now < audibleUntil || (audibleEnded !== null && now < audibleEnded + DEFAULT_TAIL_MS);
      const frame = new Int16Array(FRAME);
      if (audible) {
        for (let i = 0; i < FRAME; i++) frame[i] = echo[(echoAt + i) % echo.length] ?? ECHO;
        echoAt += FRAME;
        echoFrames++;
      } else {
        const offset = Math.round(((now - t0 - FRAME_MS - 500) * 16000) / 1000);
        for (let i = 0; i < FRAME; i++) {
          const sample = user[offset + i];
          if (sample !== undefined && offset + i >= 0) frame[i] = sample;
        }
      }
      h.mic.push(frame);
    }, FRAME_MS);
    await vi.advanceTimersByTimeAsync(20_000);
    clearInterval(timer);
    await engine.stop();

    expect(echoFrames).toBeGreaterThan(0);
    expect(sent).toHaveLength(1);
    for (const wav of sent) expect(wav.get(ECHO) ?? 0).toBe(0);
  });
});
