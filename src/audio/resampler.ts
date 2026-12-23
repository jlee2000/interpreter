/**
 * Streaming sample-rate conversion to 16 kHz, plus the small conversions around it.
 * Pure: no browser APIs, so it is unit-tested in Node with sine waves.
 *
 * Method: polyphase windowed-sinc interpolation. The kernel is a low-pass at the lower
 * of the two Nyquist frequencies (so it is also the anti-alias filter before decimation):
 * flat to 0.406 of the lower rate (6.5 kHz for 16 kHz output), at least 80 dB down from
 * half the lower rate (8 kHz), Kaiser window. Positions are tracked with integers
 * (input rate / output rate as a reduced fraction), so 44.1 kHz and 48 kHz are exact and
 * nothing drifts. The last `2 * halfWidth` input samples are carried across blocks, so the
 * output of a stream cut into blocks of any size is identical to the output of one call.
 */

export const TARGET_RATE = 16000;

const STOPBAND_DB = 80;
/** Passband edge as a fraction of the lower rate: 6.5 kHz when the output is 16 kHz. */
const PASSBAND_EDGE = 0.40625;
/** Stopband edge as a fraction of the lower rate: its Nyquist frequency. */
const STOPBAND_EDGE = 0.5;
/** Phases are exact up to this many; beyond it (odd rates only) the nearest phase is used. */
const MAX_PHASES = 1024;

export interface StreamingResampler {
  readonly inputRate: number;
  readonly outputRate: number;
  /** Feed the next block. Returns every output sample that is now complete. */
  process(input: Float32Array): Float32Array;
  /** End of stream: returns the remaining output so the total is ceil(inputs * out / in). */
  flush(): Float32Array;
  /** Forget all state, as if new. */
  reset(): void;
}

const gcd = (a: number, b: number): number => {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) [x, y] = [y, x % y];
  return x;
};

/** Zeroth-order modified Bessel function of the first kind (series), for the Kaiser window. */
function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  const half = x / 2;
  for (let k = 1; k < 64; k++) {
    term *= (half / k) * (half / k);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum;
}

interface Kernel {
  halfWidth: number;
  phases: number;
  /** `phases` kernels of `2 * halfWidth` taps each, tap j weighting input i - halfWidth + 1 + j. */
  taps: Float32Array;
}

const kernelCache = new Map<string, Kernel>();

function designKernel(inputRate: number, outputRate: number, phases: number): Kernel {
  const cacheKey = `${inputRate}:${outputRate}:${phases}`;
  const cached = kernelCache.get(cacheKey);
  if (cached) return cached;

  const lower = Math.min(inputRate, outputRate);
  const passEdge = PASSBAND_EDGE * lower;
  const stopEdge = STOPBAND_EDGE * lower;
  const cutoff = (passEdge + stopEdge) / 2;
  // Kaiser design formulas, with frequencies normalised to the input rate.
  const deltaOmega = (2 * Math.PI * (stopEdge - passEdge)) / inputRate;
  const length = Math.ceil((STOPBAND_DB - 8) / (2.285 * deltaOmega)) + 1;
  const halfWidth = Math.max(2, Math.ceil(length / 2));
  const beta = 0.1102 * (STOPBAND_DB - 8.7);
  const i0Beta = besselI0(beta);
  const fc = cutoff / inputRate; // cycles per input sample

  const width = 2 * halfWidth;
  const taps = new Float32Array(phases * width);
  const row = new Float64Array(width);
  for (let p = 0; p < phases; p++) {
    const fraction = p / phases;
    let sum = 0;
    for (let j = 0; j < width; j++) {
      // Distance from the output position to input sample (i - halfWidth + 1 + j).
      const d = j - halfWidth + 1 - fraction;
      const x = 2 * fc * d;
      const sinc = d === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const r = d / halfWidth;
      const window = Math.abs(r) >= 1 ? 0 : besselI0(beta * Math.sqrt(1 - r * r)) / i0Beta;
      row[j] = 2 * fc * sinc * window;
      sum += row[j] ?? 0;
    }
    // Unity gain at DC for every phase, so the level never depends on the fractional position.
    for (let j = 0; j < width; j++) taps[p * width + j] = (row[j] ?? 0) / sum;
  }
  const kernel = { halfWidth, phases, taps };
  kernelCache.set(cacheKey, kernel);
  return kernel;
}

export function createStreamingResampler(inputRate: number, outputRate: number = TARGET_RATE): StreamingResampler {
  const inRate = Math.round(inputRate);
  const outRate = Math.round(outputRate);
  if (!(inRate > 0) || !(outRate > 0)) throw new RangeError(`Bad sample rates ${inputRate} -> ${outputRate}`);

  if (inRate === outRate) {
    return {
      inputRate: inRate,
      outputRate: outRate,
      process: (input) => input.slice(),
      flush: () => new Float32Array(0),
      reset: () => undefined,
    };
  }

  const divisor = gcd(inRate, outRate);
  /** Input samples per output sample, as num / den. */
  const num = inRate / divisor;
  const den = outRate / divisor;
  const phases = Math.min(den, MAX_PHASES);
  const { halfWidth, taps } = designKernel(inRate, outRate, phases);
  const width = 2 * halfWidth;

  let buffer = new Float32Array(0);
  let length = 0;
  /** Integer input index (in `buffer`) of the next output sample, and its remainder over `den`. */
  let posInt = 0;
  let posRem = 0;
  let totalIn = 0;
  let totalOut = 0;

  const reset = () => {
    buffer = new Float32Array(Math.max(4096, width * 4));
    // Virtual zeros before the first sample, so output 0 sits exactly on input 0.
    length = halfWidth - 1;
    buffer.fill(0, 0, length);
    posInt = halfWidth - 1;
    posRem = 0;
    totalIn = 0;
    totalOut = 0;
  };
  reset();

  const append = (input: Float32Array) => {
    if (length + input.length > buffer.length) {
      const grown = new Float32Array(Math.max(buffer.length * 2, length + input.length));
      grown.set(buffer.subarray(0, length));
      buffer = grown;
    }
    buffer.set(input, length);
    length += input.length;
  };

  const run = (limit: number): Float32Array => {
    const capacity = Math.max(0, Math.ceil(((length - posInt) * den) / num) + 1);
    const out = new Float32Array(Math.min(capacity, Math.max(0, limit)));
    let count = 0;
    while (count < out.length && posInt + halfWidth < length) {
      let phase: number;
      let base = posInt - halfWidth + 1;
      if (phases === den) {
        phase = posRem;
      } else {
        phase = Math.round((posRem * phases) / den);
        if (phase === phases) {
          phase = 0;
          base += 1;
          if (base + width > length) break;
        }
      }
      const offset = phase * width;
      let acc = 0;
      for (let j = 0; j < width; j++) acc += (buffer[base + j] ?? 0) * (taps[offset + j] ?? 0);
      out[count++] = acc;
      const advanced = posRem + num;
      posInt += Math.floor(advanced / den);
      posRem = advanced % den;
    }
    // Keep only what later outputs still need.
    const keepFrom = posInt - halfWidth + 1;
    if (keepFrom > 0) {
      buffer.copyWithin(0, keepFrom, length);
      length -= keepFrom;
      posInt -= keepFrom;
    }
    totalOut += count;
    return count === out.length ? out : out.subarray(0, count);
  };

  return {
    inputRate: inRate,
    outputRate: outRate,
    process(input) {
      append(input);
      totalIn += input.length;
      return run(Number.MAX_SAFE_INTEGER);
    },
    flush() {
      const expected = Math.ceil((totalIn * den) / num);
      append(new Float32Array(width + 1));
      const out = run(expected - totalOut);
      return out;
    },
    reset,
  };
}

/** Float samples in [-1, 1] to 16-bit PCM, rounded and clipped. */
export function floatToPcm16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const scaled = Math.round((input[i] ?? 0) * 32768);
    out[i] = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
  }
  return out;
}

/** 16-bit PCM to float samples in [-1, 1). */
export function pcm16ToFloat(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) out[i] = (input[i] ?? 0) / 32768;
  return out;
}

/** One-shot: resample mono float audio to 16 kHz PCM16. */
export function resampleTo16k(input: Float32Array, inputRate: number): Int16Array {
  const resampler = createStreamingResampler(inputRate, TARGET_RATE);
  const head = resampler.process(input);
  const tail = resampler.flush();
  const all = new Float32Array(head.length + tail.length);
  all.set(head);
  all.set(tail, head.length);
  return floatToPcm16(all);
}

/** Cuts a stream of PCM16 samples into frames of exactly `size` samples. */
export interface Framer {
  push(samples: Int16Array): void;
  /** Drop a partial frame. */
  reset(): void;
}

export function createFramer(size: number, emit: (frame: Int16Array) => void): Framer {
  let frame = new Int16Array(size);
  let filled = 0;
  return {
    push(samples) {
      let offset = 0;
      while (offset < samples.length) {
        const take = Math.min(size - filled, samples.length - offset);
        frame.set(samples.subarray(offset, offset + take), filled);
        filled += take;
        offset += take;
        if (filled === size) {
          const full = frame;
          frame = new Int16Array(size);
          filled = 0;
          emit(full);
        }
      }
    },
    reset() {
      filled = 0;
    },
  };
}
