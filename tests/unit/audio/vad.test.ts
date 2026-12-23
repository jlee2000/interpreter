import { describe, expect, it } from 'vitest';
import { createVadSegmenter, VAD_DEFAULTS, type VadOptions } from '../../../src/audio';
import {
  concatPcm,
  faintNoise,
  FRAME,
  framesOf,
  locate,
  noiseSource,
  RATE,
  silence,
  speechLike,
} from './helpers/signals';

interface Run {
  utterances: Array<{ pcm: Int16Array; at: number }>;
  speaking: boolean[];
}

/** Push PCM through a fresh VAD in 1600-sample frames; `at` is the sample count when each utterance came out. */
function runVad(pcm: Int16Array, options?: VadOptions, frameSize = FRAME): Run & { vad: ReturnType<typeof createVadSegmenter> } {
  const vad = createVadSegmenter(options);
  const result: Run = { utterances: [], speaking: [] };
  let pushed = 0;
  vad.onUtterance((u) => result.utterances.push({ pcm: u, at: pushed }));
  vad.onSpeakingChange((s) => result.speaking.push(s));
  for (const frame of framesOf(pcm, frameSize)) {
    pushed += frame.length;
    vad.push(frame);
  }
  return { ...result, vad };
}

const sec = (samples: number) => samples / RATE;

describe('VAD defaults', () => {
  it('match the brief', () => {
    expect(VAD_DEFAULTS.endSilenceMs).toBe(700);
    expect(VAD_DEFAULTS.minSpeechMs).toBe(250);
    expect(VAD_DEFAULTS.maxUtteranceMs).toBe(30_000);
    expect(VAD_DEFAULTS.preRollMs).toBe(300);
  });
});

describe('VAD on synthetic signals', () => {
  it('emits nothing for digital silence', () => {
    const run = runVad(silence(20));
    expect(run.utterances).toHaveLength(0);
    expect(run.speaking).toEqual([]);
  });

  it.each([-70, -60, -55])('emits nothing for faint room noise at %i dBFS', (level) => {
    expect(runVad(faintNoise(20, level)).utterances).toHaveLength(0);
  });

  it('emits nothing for steady loud noise once it has learned the floor, even when it starts at once', () => {
    expect(runVad(faintNoise(20, -35, 9)).utterances).toHaveLength(0);
  });

  it('emits one utterance for speech between silences, with pre-roll and trailing padding', () => {
    const speech = speechLike(2);
    const pcm = concatPcm(silence(1), speech, silence(1.5));
    const run = runVad(pcm);
    expect(run.utterances).toHaveLength(1);
    const where = locate(run.utterances[0]?.pcm ?? new Int16Array(), pcm);
    expect(where).not.toBeNull();
    const start = sec(where?.start ?? 0);
    const end = sec(where?.end ?? 0);
    // Speech is at 1.0 to 3.0 s; pre-roll 300 ms, trailing pad 200 ms. The end can come a
    // little early: after 2 s without a dip the floor has risen to this signal's syllable troughs.
    expect(start).toBeGreaterThanOrEqual(0.66);
    expect(start).toBeLessThanOrEqual(0.72);
    expect(end).toBeGreaterThanOrEqual(3.1);
    expect(end).toBeLessThanOrEqual(3.3);
    // It is emitted once 700 ms of silence has passed, not before.
    expect(sec(run.utterances[0]?.at ?? 0)).toBeGreaterThanOrEqual(3.7);
    expect(sec(run.utterances[0]?.at ?? 0)).toBeLessThanOrEqual(3.9);
    expect(run.speaking).toEqual([true, false]);
  });

  it('copies the samples unchanged', () => {
    const pcm = concatPcm(silence(0.5), speechLike(1, { seed: 3 }), silence(1));
    const run = runVad(pcm);
    const u = run.utterances[0]?.pcm ?? new Int16Array();
    const where = locate(u, pcm);
    expect(Array.from(u)).toEqual(Array.from(pcm.subarray(where?.start ?? 0, where?.end ?? 0)));
  });

  it('keeps a pause shorter than the end silence inside the utterance', () => {
    const pcm = concatPcm(silence(0.5), speechLike(2), silence(0.5), speechLike(2, { seed: 4 }), silence(1.5));
    expect(runVad(pcm).utterances).toHaveLength(1);
  });

  it('splits at a pause of one second', () => {
    const pcm = concatPcm(silence(0.5), speechLike(2), silence(1), speechLike(2, { seed: 4 }), silence(1.5));
    const run = runVad(pcm);
    expect(run.utterances).toHaveLength(2);
    const [a, b] = run.utterances.map((u) => locate(u.pcm, pcm));
    expect(a && b && a.end <= b.start).toBe(true);
  });

  it('drops a burst shorter than the minimum speech', () => {
    const pcm = concatPcm(silence(1), speechLike(0.12), silence(2));
    const run = runVad(pcm);
    expect(run.utterances).toHaveLength(0);
    // It did look like speech for a moment.
    expect(run.speaking).toEqual([true, false]);
  });

  it('keeps a short word longer than the minimum speech', () => {
    expect(runVad(concatPcm(silence(1), speechLike(0.4), silence(1.5))).utterances).toHaveLength(1);
  });

  it('finds speech in noise 18 dB below it, starting with the noise', () => {
    const noise = faintNoise(8, -38, 21);
    const speech = speechLike(4, { seed: 6 });
    const mixed = Int16Array.from(noise, (n, i) => {
      const s = i >= RATE * 2 && i < RATE * 6 ? (speech[i - RATE * 2] ?? 0) : 0;
      return Math.max(-32768, Math.min(32767, n + s));
    });
    const run = runVad(mixed);
    expect(run.utterances).toHaveLength(1);
    const where = locate(run.utterances[0]?.pcm ?? new Int16Array(), mixed);
    expect(sec(where?.start ?? 0)).toBeGreaterThan(1.5);
    expect(sec(where?.end ?? 0)).toBeLessThan(6.5);
  });

  it('cuts an utterance at the maximum length at its quietest recent point, losing nothing', () => {
    // 40 s of speech with short dips every 2.5 s, one of them deeper, never 700 ms of silence.
    const parts: Int16Array[] = [silence(0.5)];
    for (let i = 0; i < 16; i++) {
      parts.push(speechLike(2.2, { seed: 10 + i }));
      parts.push(i === 10 ? silence(0.3) : faintNoise(0.3, -45, i));
    }
    parts.push(silence(1.5));
    const pcm = concatPcm(...parts);
    const run = runVad(pcm);
    expect(run.utterances.length).toBe(2);
    const first = locate(run.utterances[0]?.pcm ?? new Int16Array(), pcm);
    const second = locate(run.utterances[1]?.pcm ?? new Int16Array(), pcm);
    expect(sec((first?.end ?? 0) - (first?.start ?? 0))).toBeLessThanOrEqual(30.01);
    // The utterance starts at 0.2 s (0.5 s minus the pre-roll), so it reaches 30 s at 30.2 s.
    // The quietest point of its last 3 s is the digital-silence dip at 0.5 + 10 * 2.5 + 2.2 = 27.7 s.
    const cutSec = sec(first?.end ?? 0);
    expect(cutSec).toBeGreaterThanOrEqual(27.72);
    expect(cutSec).toBeLessThanOrEqual(28.02);
    // The second utterance continues exactly where the first ended.
    expect(second?.start).toBe(first?.end);
  });

  it('cuts a sentence with no pause at all after the maximum length', () => {
    const pcm = concatPcm(silence(0.5), speechLike(45, { seed: 2 }), silence(1.5));
    const run = runVad(pcm, { maxUtteranceMs: 20_000 });
    expect(run.utterances.length).toBe(3);
    for (const u of run.utterances) expect(sec(u.pcm.length)).toBeLessThanOrEqual(20.01);
  });

  it('keeps a 25 s sentence with ordinary pauses in one piece', () => {
    const parts: Int16Array[] = [silence(0.3)];
    for (let i = 0; i < 10; i++) {
      parts.push(speechLike(2.2, { seed: 30 + i }));
      parts.push(silence(0.3));
    }
    parts.push(silence(1.5));
    expect(runVad(concatPcm(...parts)).utterances).toHaveLength(1);
  });

  it('does not depend on how the audio is framed', () => {
    const pcm = concatPcm(silence(0.7), speechLike(1.5), silence(1), speechLike(1, { seed: 9 }), silence(1.2));
    const byFrames = runVad(pcm, undefined, FRAME).utterances.map((u) => locate(u.pcm, pcm));
    const bySmall = runVad(pcm, undefined, 128).utterances.map((u) => locate(u.pcm, pcm));
    expect(bySmall).toEqual(byFrames);
  });

  it('endTurn emits what has been collected when it holds speech', () => {
    const vad = createVadSegmenter();
    const out: Int16Array[] = [];
    vad.onUtterance((u) => out.push(u));
    for (const frame of framesOf(concatPcm(silence(0.5), speechLike(1.5)))) vad.push(frame);
    expect(out).toHaveLength(0);
    vad.endTurn();
    expect(out).toHaveLength(1);
    expect(sec(out[0]?.length ?? 0)).toBeGreaterThan(1.5);
    vad.endTurn();
    expect(out).toHaveLength(1);
  });

  it('endTurn emits nothing for silence or a burst too short to be speech', () => {
    const vad = createVadSegmenter();
    const out: Int16Array[] = [];
    vad.onUtterance((u) => out.push(u));
    for (const frame of framesOf(silence(2))) vad.push(frame);
    vad.endTurn();
    for (const frame of framesOf(concatPcm(silence(0.5), speechLike(0.1)))) vad.push(frame);
    vad.endTurn();
    expect(out).toHaveLength(0);
  });

  it('reset drops a partial utterance and its pre-roll', () => {
    const vad = createVadSegmenter();
    const out: Int16Array[] = [];
    const speaking: boolean[] = [];
    vad.onUtterance((u) => out.push(u));
    vad.onSpeakingChange((s) => speaking.push(s));
    const first = speechLike(1.5, { tag: 5 });
    for (const frame of framesOf(concatPcm(silence(0.5), first))) vad.push(frame);
    vad.reset();
    expect(speaking).toEqual([true, false]);
    for (const frame of framesOf(silence(1.5))) vad.push(frame);
    expect(out).toHaveLength(0);
    const second = speechLike(1, { tag: 2, seed: 8 });
    for (const frame of framesOf(concatPcm(second, silence(1)))) vad.push(frame);
    expect(out).toHaveLength(1);
    // Nothing from before the reset is in it.
    expect(Array.from(out[0] ?? []).some((s) => s !== 0 && (s & 7) === 5)).toBe(false);
  });

  it('is driven by frames only: a run is the same however fast it is fed', () => {
    const pcm = concatPcm(silence(0.4), speechLike(1.2), silence(1));
    const a = runVad(pcm).utterances.map((u) => u.pcm.length);
    const b = runVad(pcm).utterances.map((u) => u.pcm.length);
    expect(a).toEqual(b);
    expect(a).toHaveLength(1);
  });

  it('copes with random noise bursts without emitting them', () => {
    const random = noiseSource(4);
    const pcm = silence(10);
    for (let k = 0; k < 10; k++) {
      const at = Math.floor(((k + 0.5) / 10) * pcm.length);
      for (let i = 0; i < 0.05 * RATE; i++) pcm[at + i] = Math.round(random() * 12000);
    }
    expect(runVad(pcm).utterances).toHaveLength(0);
  });
});
