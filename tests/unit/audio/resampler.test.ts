import { describe, expect, it } from 'vitest';
import {
  createFramer,
  createStreamingResampler,
  floatToPcm16,
  pcm16ToFloat,
  resampleTo16k,
} from '../../../src/audio';
import { db, noiseSource, rms, sine, toneAmplitude, zeroCrossingFrequency } from './helpers/signals';

const RATES = [44100, 48000] as const;
/** Skip the filter's start-up and end so measurements see the steady state. */
const EDGE = 400;

function streamInBlocks(input: Float32Array, rate: number, sizes: number[]): Float32Array {
  const resampler = createStreamingResampler(rate, 16000);
  const parts: Float32Array[] = [];
  let offset = 0;
  let i = 0;
  while (offset < input.length) {
    const size = sizes[i++ % sizes.length] ?? 128;
    parts.push(resampler.process(input.subarray(offset, offset + size)));
    offset += size;
  }
  parts.push(resampler.flush());
  const out = new Float32Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

describe.each(RATES)('resampling %i Hz to 16 kHz', (rate) => {
  it.each([200, 440, 1000, 3000, 6000])('keeps a %i Hz tone at the same frequency and level', (frequency) => {
    const input = sine(frequency, 1, rate, 0.5);
    const out = pcm16ToFloat(resampleTo16k(input, rate));
    expect(out.length).toBe(Math.ceil((input.length * 16000) / rate));
    const measured = zeroCrossingFrequency(out, 16000, EDGE, out.length - EDGE);
    expect(Math.abs(measured - frequency) / frequency).toBeLessThan(0.002);
    const levelDb = db(toneAmplitude(out, frequency, 16000, EDGE, out.length - EDGE)) - db(0.5);
    expect(Math.abs(levelDb)).toBeLessThan(0.1);
  });

  it.each([8500, 10000, 12000, 15000, 20000])('removes a %i Hz tone (above the 8 kHz output Nyquist)', (frequency) => {
    const input = sine(frequency, 1, rate, 0.5);
    const out = pcm16ToFloat(resampleTo16k(input, rate));
    // What is left is under -70 dB of the input (16-bit rounding sets the floor near -90 dB).
    expect(db(rms(out, EDGE, out.length - EDGE)) - db(0.5 / Math.SQRT2)).toBeLessThan(-70);
  });

  it('removes the energy above 8 kHz from white noise and keeps the band below 6 kHz', () => {
    const random = noiseSource(11);
    const input = new Float32Array(rate);
    for (let i = 0; i < input.length; i++) input[i] = 0.3 * random();
    const out = pcm16ToFloat(resampleTo16k(input, rate));
    // White noise: power is spread evenly to rate/2. The output can hold at most the share
    // below 8 kHz, and at least the share below 6.5 kHz (the passband edge).
    const share = rms(out, EDGE, out.length - EDGE) ** 2 / rms(input) ** 2;
    expect(share).toBeLessThan(8000 / (rate / 2) + 0.01);
    expect(share).toBeGreaterThan(6500 / (rate / 2) - 0.01);
  });

  it('gives the same output whatever the block sizes, so block edges cannot click', () => {
    const input = new Float32Array(rate);
    const tone = sine(997, 1, rate, 0.4);
    const random = noiseSource(5);
    for (let i = 0; i < input.length; i++) input[i] = (tone[i] ?? 0) + 0.05 * random();
    const whole = streamInBlocks(input, rate, [input.length]);
    for (const sizes of [[128], [1024], [1, 7, 333, 128, 4096], [127, 129]]) {
      const pieces = streamInBlocks(input, rate, sizes);
      expect(pieces.length).toBe(whole.length);
      let worst = 0;
      for (let i = 0; i < whole.length; i++) worst = Math.max(worst, Math.abs((pieces[i] ?? 0) - (whole[i] ?? 0)));
      expect(worst).toBeLessThan(1e-6);
    }
  });

  it('has no step at block edges in a streamed sine (largest sample-to-sample change is the sine’s own)', () => {
    const input = sine(1000, 1, rate, 0.5);
    const out = streamInBlocks(input, rate, [128]);
    let largest = 0;
    for (let i = EDGE + 1; i < out.length - EDGE; i++) largest = Math.max(largest, Math.abs((out[i] ?? 0) - (out[i - 1] ?? 0)));
    // A 1 kHz sine of amplitude 0.5 at 16 kHz moves at most 2 * 0.5 * sin(pi * 1000 / 16000) per sample.
    expect(largest).toBeLessThan(2 * 0.5 * Math.sin((Math.PI * 1000) / 16000) * 1.01);
  });

  it('keeps time: a 30 s stream in 128-sample blocks gives exactly ceil(n * 16000 / rate) samples', () => {
    const resampler = createStreamingResampler(rate, 16000);
    let total = 0;
    let fed = 0;
    const block = new Float32Array(128);
    while (fed < 30 * rate) {
      total += resampler.process(block).length;
      fed += block.length;
    }
    total += resampler.flush().length;
    expect(total).toBe(Math.ceil((fed * 16000) / rate));
  });
});

describe('16 kHz input', () => {
  it('passes through unchanged', () => {
    const input = new Float32Array(1000);
    const random = noiseSource(2);
    for (let i = 0; i < input.length; i++) input[i] = Math.round(random() * 20000) / 32768;
    const out = resampleTo16k(input, 16000);
    expect(Array.from(out)).toEqual(Array.from(floatToPcm16(input)));
  });
});

describe('other rates', () => {
  it.each([22050, 24000, 96000, 44101])('handles %i Hz without drifting', (rate) => {
    const input = sine(1000, 0.5, rate, 0.5);
    const out = pcm16ToFloat(resampleTo16k(input, rate));
    expect(Math.abs(out.length - Math.ceil((input.length * 16000) / rate))).toBeLessThanOrEqual(1);
    expect(Math.abs(zeroCrossingFrequency(out, 16000, EDGE, out.length - EDGE) - 1000)).toBeLessThan(2);
  });
});

describe('floatToPcm16', () => {
  it('rounds and clips', () => {
    expect(Array.from(floatToPcm16(new Float32Array([0, 0.5, -0.5, 1, -1, 2, -2])))).toEqual([
      0, 16384, -16384, 32767, -32768, 32767, -32768,
    ]);
  });
});

describe('createFramer', () => {
  it('emits frames of exactly the requested size from any block sizes, in order', () => {
    const frames: Int16Array[] = [];
    const framer = createFramer(1600, (frame) => frames.push(frame));
    let next = 0;
    for (const size of [1, 999, 1600, 3, 4000, 597]) {
      const block = new Int16Array(size);
      for (let i = 0; i < size; i++) block[i] = (next++ % 30000) - 15000;
      framer.push(block);
    }
    expect(frames.length).toBe(Math.floor(next / 1600));
    frames.forEach((frame, f) => {
      expect(frame.length).toBe(1600);
      expect(frame[0]).toBe(((f * 1600) % 30000) - 15000);
    });
  });
});
