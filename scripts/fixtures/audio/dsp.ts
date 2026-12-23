// Small, deterministic signal helpers for fixture generation.

export const dbToAmp = (db: number): number => 10 ** (db / 20);
export const ampToDb = (amp: number): number => 20 * Math.log10(Math.max(amp, 1e-12));

/** mulberry32: a tiny seeded PRNG returning floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rms(x: Float32Array, start = 0, end = x.length): number {
  let sum = 0;
  for (let i = start; i < end; i++) {
    const v = x[i] ?? 0;
    sum += v * v;
  }
  return end > start ? Math.sqrt(sum / (end - start)) : 0;
}

export function peak(x: Float32Array): number {
  let p = 0;
  for (const v of x) p = Math.max(p, Math.abs(v));
  return p;
}

/**
 * Active speech level: RMS over 20 ms frames whose own RMS is above -45 dBFS.
 * A simplified take on ITU-T P.56, so pauses inside a sentence do not dilute the level.
 */
export function activeRms(x: Float32Array, sampleRate: number): number {
  const frame = Math.round(sampleRate * 0.02);
  const floor = dbToAmp(-45);
  let sum = 0;
  let count = 0;
  for (let start = 0; start + frame <= x.length; start += frame) {
    const r = rms(x, start, start + frame);
    if (r > floor) {
      sum += r * r * frame;
      count += frame;
    }
  }
  return count > 0 ? Math.sqrt(sum / count) : 0;
}

/** Pink noise (Paul Kellet's refined filter) with unit RMS, from a seeded PRNG. */
export function pinkNoise(length: number, seed: number): Float32Array {
  const rand = mulberry32(seed);
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  const warmUp = 8192;
  const out = new Float32Array(length);
  for (let i = -warmUp; i < length; i++) {
    const white = rand() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
    b6 = white * 0.115926;
    if (i >= 0) out[i] = pink;
  }
  let mean = 0;
  for (const v of out) mean += v;
  mean /= Math.max(1, length);
  for (let i = 0; i < length; i++) out[i] = (out[i] ?? 0) - mean;
  const r = rms(out);
  if (r > 0) for (let i = 0; i < length; i++) out[i] = (out[i] ?? 0) / r;
  return out;
}

/**
 * Cuts the synthesiser's own leading and trailing silence. Keeps a short margin
 * so soft onsets and decays survive, and fades the margins to avoid clicks.
 * Returns null when nothing in the clip rises above the threshold.
 */
export function trimSilence(x: Float32Array, sampleRate: number): Float32Array | null {
  const frame = Math.round(sampleRate * 0.005);
  const threshold = dbToAmp(-54);
  let first = -1;
  let last = -1;
  for (let start = 0; start < x.length; start += frame) {
    let p = 0;
    const end = Math.min(x.length, start + frame);
    for (let i = start; i < end; i++) p = Math.max(p, Math.abs(x[i] ?? 0));
    if (p >= threshold) {
      if (first < 0) first = start;
      last = end;
    }
  }
  if (first < 0) return null;
  const begin = Math.max(0, first - Math.round(sampleRate * 0.02));
  const finish = Math.min(x.length, last + Math.round(sampleRate * 0.04));
  const out = x.slice(begin, finish);
  const fade = Math.min(Math.round(sampleRate * 0.005), Math.floor(out.length / 2));
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    out[i] = (out[i] ?? 0) * g;
    const j = out.length - 1 - i;
    out[j] = (out[j] ?? 0) * g;
  }
  return out;
}

/** Scales a clip so its active speech level hits `targetDb`, without its peak passing `peakDb`. */
export function normalise(
  x: Float32Array,
  sampleRate: number,
  targetDb: number,
  peakDb: number,
): Float32Array {
  const level = activeRms(x, sampleRate);
  const p = peak(x);
  if (level <= 0 || p <= 0) return x.slice();
  const gain = Math.min(dbToAmp(targetDb) / level, dbToAmp(peakDb) / p);
  return x.map((v) => v * gain);
}

export function silence(seconds: number, sampleRate: number): Float32Array {
  return new Float32Array(Math.round(seconds * sampleRate));
}

export function concat(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}
