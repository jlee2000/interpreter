import type { VadSegmenter } from '../contracts';
import { createEmitter } from './emitter';

/**
 * Voice activity detection for the Standard engine (D-009): an energy detector with an
 * adaptive noise floor. Driven only by the frames pushed in, never by the clock, so tests
 * can feed audio far faster than real time.
 *
 * Every 20 ms window:
 * 1. A 100 Hz high-pass (detection path only; the emitted audio is untouched) removes DC
 *    and rumble, which dominate real room noise and carry little speech.
 * 2. The level is the mean power of the last three windows (60 ms), in dBFS.
 * 3. The noise floor is the lowest level of the last two seconds (minimum statistics).
 *    Speech always has dips between syllables, so the floor stays near the real noise
 *    even during a long sentence, and it adapts within two seconds when the room gets
 *    louder, including when the very first frames are already noise.
 * 4. Speech starts when the level is `onsetMarginDb` over the floor (and over
 *    `minOnsetDb`, so faint room tone and digital silence never count); it continues
 *    while windows are `continueMarginDb` over the floor (hysteresis).
 * 5. An utterance ends after `endSilenceMs` without speech windows. It is emitted with
 *    `preRollMs` of audio from before the start and `trailingPadMs` after the last speech
 *    window, if it held at least `minSpeechMs` of speech windows; shorter bursts (a click,
 *    a cough) are dropped.
 * 6. An utterance that reaches `maxUtteranceMs` is cut at the quietest window of its last
 *    `cutSearchMs`, and the rest carries on as the next utterance.
 *
 * Defaults were tuned on tests/fixtures/audio: the longest pause inside a sentence there is
 * 440 ms and the gaps between dialogue turns are 1 s, so 700 ms ends a turn without splitting
 * a sentence; the noise fixtures sit at about -38 dBFS from the first sample, room tone at
 * about -60 dBFS.
 */

export interface VadOptions {
  /** Silence that ends an utterance. Default 700. */
  endSilenceMs?: number;
  /** Shorter bursts are ignored. Default 250. */
  minSpeechMs?: number;
  /** An utterance is cut here even without a pause. Default 30000. */
  maxUtteranceMs?: number;
  /** Audio kept before the detected start. Default 300. */
  preRollMs?: number;
  /** Audio kept after the last speech window. Default 200. */
  trailingPadMs?: number;
  /** Start of speech: this far over the noise floor. Default 12 dB. */
  onsetMarginDb?: number;
  /** Speech continues while this far over the noise floor. Default 8 dB. */
  continueMarginDb?: number;
  /** Start of speech: never below this level. Default -50 dBFS. */
  minOnsetDb?: number;
  /** Continuation: never below this level. Default -55 dBFS. */
  minContinueDb?: number;
  /** The noise floor is the minimum level over this long. Default 2000. */
  floorWindowMs?: number;
  /** A cut at `maxUtteranceMs` looks for the quietest point this far back. Default 3000. */
  cutSearchMs?: number;
  /** Default 16000. */
  sampleRate?: number;
}

export const VAD_DEFAULTS: Required<VadOptions> = {
  endSilenceMs: 700,
  minSpeechMs: 250,
  maxUtteranceMs: 30_000,
  preRollMs: 300,
  trailingPadMs: 200,
  onsetMarginDb: 12,
  continueMarginDb: 8,
  minOnsetDb: -50,
  minContinueDb: -55,
  floorWindowMs: 2000,
  cutSearchMs: 3000,
  sampleRate: 16000,
};

export const VAD_WINDOW_MS = 20;
const SMOOTHING_WINDOWS = 3;
const HIGH_PASS_HZ = 100;
const SILENT_DB = -120;

/** What the detector saw in one window, for tests and tuning. */
export interface VadWindowInfo {
  index: number;
  levelDb: number;
  floorDb: number;
  speech: boolean;
}

export interface VadSegmenterWithInspection extends VadSegmenter {
  /** Called for every analysed window. */
  onWindow(listener: (info: VadWindowInfo) => void): () => void;
}

interface Utterance {
  windows: Int16Array[];
  levels: number[];
  speech: boolean[];
  speechCount: number;
  lastSpeech: number;
  silenceRun: number;
}

export function createVadSegmenterImpl(options: VadOptions = {}): VadSegmenterWithInspection {
  const config = { ...VAD_DEFAULTS, ...options };
  const windowSize = Math.round((config.sampleRate * VAD_WINDOW_MS) / 1000);
  const toWindows = (ms: number) => Math.max(1, Math.round(ms / VAD_WINDOW_MS));
  const endSilenceWindows = toWindows(config.endSilenceMs);
  const minSpeechWindows = toWindows(config.minSpeechMs);
  const maxWindows = toWindows(config.maxUtteranceMs);
  const preRollWindows = Math.max(0, Math.round(config.preRollMs / VAD_WINDOW_MS));
  const trailingWindows = Math.max(0, Math.round(config.trailingPadMs / VAD_WINDOW_MS));
  const floorWindows = toWindows(config.floorWindowMs);
  const cutSearchWindows = Math.min(toWindows(config.cutSearchMs), maxWindows - 1);

  // Biquad high-pass (RBJ cookbook, Butterworth Q).
  const w0 = (2 * Math.PI * HIGH_PASS_HZ) / config.sampleRate;
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2);
  const cos = Math.cos(w0);
  const a0 = 1 + alpha;
  const b0 = (1 + cos) / 2 / a0;
  const b1 = -(1 + cos) / a0;
  const b2 = b0;
  const a1 = (-2 * cos) / a0;
  const a2 = (1 - alpha) / a0;
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;

  const utterances = createEmitter<Int16Array>();
  const speakingChanges = createEmitter<boolean>();
  const windowsSeen = createEmitter<VadWindowInfo>();

  let pending = new Int16Array(windowSize);
  let pendingFilled = 0;
  let recentPowers: number[] = [];
  const floorHistory: number[] = [];
  let preRoll: Int16Array[] = [];
  let current: Utterance | null = null;
  let speaking = false;
  let windowIndex = 0;

  const setSpeaking = (on: boolean) => {
    if (on === speaking) return;
    speaking = on;
    speakingChanges.emit(on);
  };

  const concat = (windows: Int16Array[]): Int16Array => {
    let total = 0;
    for (const w of windows) total += w.length;
    const out = new Int16Array(total);
    let offset = 0;
    for (const w of windows) {
      out.set(w, offset);
      offset += w.length;
    }
    return out;
  };

  const levelOf = (window: Int16Array): number => {
    let sum = 0;
    for (let i = 0; i < window.length; i++) {
      const x = (window[i] ?? 0) / 32768;
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      sum += y * y;
    }
    recentPowers.push(sum / window.length);
    if (recentPowers.length > SMOOTHING_WINDOWS) recentPowers.shift();
    let mean = 0;
    for (const p of recentPowers) mean += p;
    mean /= recentPowers.length;
    return mean > 0 ? Math.max(SILENT_DB, 10 * Math.log10(mean)) : SILENT_DB;
  };

  /** Emit the first `end` windows of the utterance when they hold enough speech. */
  const emitWindows = (u: Utterance, end: number): void => {
    let speechWindows = 0;
    for (let i = 0; i < end; i++) if (u.speech[i]) speechWindows++;
    if (speechWindows < minSpeechWindows) return;
    utterances.emit(concat(u.windows.slice(0, end)));
  };

  const finish = (): void => {
    const u = current;
    if (!u) return;
    current = null;
    const end = Math.min(u.windows.length, u.lastSpeech + 1 + trailingWindows);
    // The next utterance's pre-roll comes only from audio after what was emitted.
    preRoll = u.windows.slice(Math.max(end, u.windows.length - preRollWindows));
    setSpeaking(false);
    emitWindows(u, end);
  };

  const cutAtQuietest = (u: Utterance): void => {
    const from = Math.max(1, u.windows.length - cutSearchWindows);
    let quietest = u.windows.length - 1;
    for (let i = from; i < u.windows.length; i++) {
      if ((u.levels[i] ?? 0) <= (u.levels[quietest] ?? 0)) quietest = i;
    }
    const cut = quietest + 1;
    emitWindows(u, cut);
    const rest: Utterance = {
      windows: u.windows.slice(cut),
      levels: u.levels.slice(cut),
      speech: u.speech.slice(cut),
      speechCount: 0,
      lastSpeech: -1,
      silenceRun: 0,
    };
    rest.speech.forEach((isSpeech, i) => {
      if (isSpeech) {
        rest.speechCount++;
        rest.lastSpeech = i;
      }
    });
    rest.silenceRun = rest.windows.length - 1 - rest.lastSpeech;
    if (rest.speechCount === 0) {
      current = null;
      preRoll = rest.windows.slice(-preRollWindows || rest.windows.length);
      setSpeaking(false);
      return;
    }
    current = rest;
  };

  const analyse = (window: Int16Array): void => {
    const level = levelOf(window);
    floorHistory.push(level);
    if (floorHistory.length > floorWindows) floorHistory.shift();
    let floor = level;
    for (const value of floorHistory) if (value < floor) floor = value;
    const onset = Math.max(floor + config.onsetMarginDb, config.minOnsetDb);
    const continuation = Math.max(floor + config.continueMarginDb, config.minContinueDb);

    let isSpeech: boolean;
    if (!current) {
      isSpeech = level > onset;
      if (isSpeech) {
        const before = preRoll;
        preRoll = [];
        current = {
          windows: [...before, window],
          levels: [...before.map(() => SILENT_DB), level],
          speech: [...before.map(() => false), true],
          speechCount: 1,
          lastSpeech: before.length,
          silenceRun: 0,
        };
        setSpeaking(true);
      } else {
        if (preRollWindows > 0) {
          preRoll.push(window);
          if (preRoll.length > preRollWindows) preRoll.shift();
        }
      }
    } else {
      const u = current;
      isSpeech = level > continuation;
      u.windows.push(window);
      u.levels.push(level);
      u.speech.push(isSpeech);
      if (isSpeech) {
        u.speechCount++;
        u.lastSpeech = u.windows.length - 1;
        u.silenceRun = 0;
      } else {
        u.silenceRun++;
      }
      if (u.silenceRun >= endSilenceWindows) finish();
      else if (u.windows.length >= maxWindows) cutAtQuietest(u);
    }
    windowsSeen.emit({ index: windowIndex++, levelDb: level, floorDb: floor, speech: isSpeech });
  };

  return {
    push(frame) {
      let offset = 0;
      while (offset < frame.length) {
        const take = Math.min(windowSize - pendingFilled, frame.length - offset);
        pending.set(frame.subarray(offset, offset + take), pendingFilled);
        pendingFilled += take;
        offset += take;
        if (pendingFilled === windowSize) {
          const window = pending;
          pending = new Int16Array(windowSize);
          pendingFilled = 0;
          analyse(window);
        }
      }
    },
    endTurn() {
      finish();
    },
    reset() {
      current = null;
      preRoll = [];
      pendingFilled = 0;
      recentPowers = [];
      x1 = x2 = y1 = y2 = 0;
      setSpeaking(false);
    },
    onUtterance(listener) {
      return utterances.on(listener);
    },
    onSpeakingChange(listener) {
      return speakingChanges.on(listener);
    },
    onWindow(listener) {
      return windowsSeen.on(listener);
    },
  };
}
