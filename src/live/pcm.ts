/**
 * PCM16 helpers for the Live socket: base64 in both directions without Node's Buffer
 * (the same code runs in the browser), and level measurements.
 */

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Little-endian PCM16 samples to base64. */
export function int16ToBase64(samples: Int16Array): string {
  let bytes: Uint8Array;
  if (LITTLE_ENDIAN) {
    bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
  } else {
    bytes = new Uint8Array(samples.length * 2);
    const view = new DataView(bytes.buffer);
    samples.forEach((sample, i) => view.setInt16(i * 2, sample, true));
  }
  let binary = '';
  const step = 0x2000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/** base64 of little-endian PCM16 to samples. A trailing odd byte is dropped. */
export function base64ToInt16(data: string): Int16Array {
  const binary = atob(data);
  const count = binary.length >> 1;
  const out = new Int16Array(count);
  if (LITTLE_ENDIAN) {
    const bytes = new Uint8Array(out.buffer);
    for (let i = 0; i < count * 2; i++) bytes[i] = binary.charCodeAt(i);
  } else {
    for (let i = 0; i < count; i++) {
      const lo = binary.charCodeAt(i * 2);
      const hi = binary.charCodeAt(i * 2 + 1);
      out[i] = ((hi << 8) | lo) << 16 >> 16;
    }
  }
  return out;
}

/** Largest absolute sample value. */
export function peakOf(samples: Int16Array): number {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] ?? 0;
    const a = v < 0 ? -v : v;
    if (a > peak) peak = a;
  }
  return peak;
}

/** Root mean square of the samples. */
export function rmsOf(samples: Int16Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i] ?? 0;
    sum += v * v;
  }
  return Math.sqrt(sum / samples.length);
}

export function isAllZero(samples: Int16Array): boolean {
  for (let i = 0; i < samples.length; i++) if (samples[i] !== 0) return false;
  return true;
}

const zeroFrames = new Map<number, Int16Array>();

/** A shared zero-filled frame of this length. Never write to it. */
export function zeroFrame(length: number): Int16Array {
  let frame = zeroFrames.get(length);
  if (!frame) {
    frame = new Int16Array(length);
    zeroFrames.set(length, frame);
  }
  return frame;
}

/** Samples per 100 ms microphone frame at 16 kHz. */
export const FRAME_SAMPLES = 1600;
export const FRAME_MS = 100;
/** Output audio from the Live API. */
export const OUTPUT_SAMPLE_RATE = 24000;

/**
 * Translated audio counts as speech above this peak. Silent parts from the Live API are
 * all zeros or peak at most 56 (docs/gemini-notes.md 1.5); speech peaks in the thousands.
 */
export const SPEECH_PEAK = 500;
