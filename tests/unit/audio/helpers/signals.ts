// Synthetic signals and measurements shared by the audio, engine and half-duplex tests.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AudioFixture, AudioManifest } from '../../../lib/types';

export const RATE = 16000;
export const FRAME = 1600;

export function sine(frequency: number, seconds: number, rate: number, amplitude = 0.5, phase = 0): Float32Array {
  const n = Math.round(seconds * rate);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amplitude * Math.sin((2 * Math.PI * frequency * i) / rate + phase);
  return out;
}

/** Deterministic pseudo-random numbers in [-1, 1). */
export function noiseSource(seed = 1): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 2 ** 31 - 1;
  };
}

export function rms(samples: ArrayLike<number>, start = 0, end = samples.length): number {
  let sum = 0;
  for (let i = start; i < end; i++) sum += (samples[i] ?? 0) ** 2;
  return end > start ? Math.sqrt(sum / (end - start)) : 0;
}

export const db = (value: number) => 20 * Math.log10(Math.max(value, 1e-12));

/** Amplitude of one frequency component (Goertzel), for a signal at `rate`. */
export function toneAmplitude(samples: ArrayLike<number>, frequency: number, rate: number, start = 0, end = samples.length): number {
  const n = end - start;
  const w = (2 * Math.PI * frequency) / rate;
  let re = 0;
  let im = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[start + i] ?? 0;
    re += v * Math.cos(w * i);
    im -= v * Math.sin(w * i);
  }
  return (2 * Math.sqrt(re * re + im * im)) / n;
}

/** Dominant frequency by interpolated zero crossings. */
export function zeroCrossingFrequency(samples: ArrayLike<number>, rate: number, start = 0, end = samples.length): number {
  const crossings: number[] = [];
  for (let i = start + 1; i < end; i++) {
    const a = samples[i - 1] ?? 0;
    const b = samples[i] ?? 0;
    if (a < 0 && b >= 0) crossings.push(i - 1 + a / (a - b));
  }
  if (crossings.length < 2) return 0;
  const first = crossings[0] ?? 0;
  const last = crossings[crossings.length - 1] ?? 0;
  return ((crossings.length - 1) * rate) / (last - first);
}

/**
 * Speech-like audio at 16 kHz: a harmonic voice at about 140 Hz with syllable-rate
 * amplitude modulation, plus a little noise. About -20 dBFS while voiced.
 * `tag` (0 to 7) is written into the low three bits of every non-zero sample, so tests can
 * prove where any audio that reaches the service came from.
 */
export function speechLike(seconds: number, options: { seed?: number; tag?: number; level?: number } = {}): Int16Array {
  const n = Math.round(seconds * RATE);
  const out = new Int16Array(n);
  const random = noiseSource(options.seed ?? 7);
  const level = options.level ?? 0.12;
  const f0 = 130 + ((options.seed ?? 7) % 5) * 8;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const syllable = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t);
    let voice = 0;
    for (let h = 1; h <= 12; h++) voice += Math.sin(2 * Math.PI * f0 * h * t) / h;
    const value = level * syllable * (0.8 * voice + 0.2 * random());
    let sample = Math.max(-32000, Math.min(32000, Math.round(value * 32768)));
    if (options.tag !== undefined) sample = withTag(sample, options.tag);
    out[i] = sample;
  }
  return out;
}

/** Force the low three bits of a sample to `tag` (never produces 0 for a non-zero tag). */
export function withTag(sample: number, tag: number): number {
  return (sample & ~7) | (tag & 7);
}

export const tagOf = (sample: number) => sample & 7;

export function silence(seconds: number): Int16Array {
  return new Int16Array(Math.round(seconds * RATE));
}

/** Faint noise at about `levelDb` dBFS RMS. */
export function faintNoise(seconds: number, levelDb: number, seed = 3): Int16Array {
  const random = noiseSource(seed);
  const n = Math.round(seconds * RATE);
  const out = new Int16Array(n);
  // Uniform noise in [-a, a] has RMS a / sqrt(3).
  const amplitude = 10 ** (levelDb / 20) * Math.sqrt(3) * 32768;
  for (let i = 0; i < n; i++) out[i] = Math.round(random() * amplitude);
  return out;
}

export function concatPcm(...parts: Int16Array[]): Int16Array {
  const out = new Int16Array(parts.reduce((sum, p) => sum + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** Split PCM into frames of `size` samples; the last one is zero-padded. */
export function framesOf(pcm: Int16Array, size = FRAME): Int16Array[] {
  const frames: Int16Array[] = [];
  for (let i = 0; i < pcm.length; i += size) {
    const frame = new Int16Array(size);
    frame.set(pcm.subarray(i, Math.min(pcm.length, i + size)));
    frames.push(frame);
  }
  return frames;
}

// ---------- Fixtures ----------

const AUDIO_DIR = fileURLToPath(new URL('../../../fixtures/audio/', import.meta.url));

export function loadManifest(): AudioManifest {
  return JSON.parse(readFileSync(`${AUDIO_DIR}manifest.json`, 'utf8')) as AudioManifest;
}

/** The samples of a fixture (the generator writes 44-byte headers; this walks the chunks anyway). */
export function fixtureSamples(fixture: AudioFixture): Int16Array {
  const bytes = new Uint8Array(readFileSync(`${AUDIO_DIR}${fixture.file}`));
  return pcmOfWav(bytes);
}

/** Samples of a 16-bit PCM WAV file, found by walking the RIFF chunks. */
export function pcmOfWav(bytes: Uint8Array): Int16Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const size = view.getUint32(offset + 4, true);
    if (tag(offset) === 'data') {
      const start = offset + 8;
      const count = Math.floor(Math.min(size, bytes.byteLength - start) / 2);
      const out = new Int16Array(count);
      for (let i = 0; i < count; i++) out[i] = view.getInt16(start + i * 2, true);
      return out;
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error('no data chunk');
}

/**
 * Where an utterance sits in the audio it was cut from, in samples, found by matching its
 * first 64 non-silent samples exactly (the VAD copies samples unchanged). Null if not found.
 */
export function locate(utterance: Int16Array, source: Int16Array): { start: number; end: number } | null {
  let k = 0;
  while (k < utterance.length && utterance[k] === 0) k++;
  const probe = Math.min(64, utterance.length - k);
  if (probe <= 0) return null;
  outer: for (let i = 0; i + probe <= source.length; i++) {
    for (let j = 0; j < probe; j++) if (source[i + j] !== utterance[k + j]) continue outer;
    const start = i - k;
    return { start, end: start + utterance.length };
  }
  return null;
}
