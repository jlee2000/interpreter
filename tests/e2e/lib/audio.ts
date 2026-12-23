import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadAudioManifest, readFixture, wavSamples } from '../../lib/at';
import { ROOT } from '../../lib/env';
import type { AudioFixture, AudioSegment } from '../../lib/types';

/**
 * WAV files for Chromium's fake microphone (`--use-file-for-fake-audio-capture=<file>%noloop`).
 *
 * The file starts playing when capture starts, and an engine needs a moment before it listens,
 * so a test never feeds a fixture directly: it builds a file of leading silence, the fixture
 * speech, gaps and trailing silence, and knows where every utterance sits in it.
 * Files go to test-results/e2e-audio/, which is git-ignored and emptied at the start of each run.
 */

export const AUDIO_DIR = resolve(ROOT, 'test-results', 'e2e-audio');

/** The fixtures are 16 kHz mono. The harness spec proves Chromium accepts that rate. */
export const FIXTURE_RATE = 16_000;

/** Silence the Standard engine is given before the first utterance. Measured in AT-7, see the report. */
export const STANDARD_LEAD_SEC = 3;
/** Silence the Live engine is given before the first utterance: its sockets can take up to 8 s to open. */
export const LIVE_LEAD_SEC = 10;

export type AudioPart = { silence: number } | { fixture: string };

export interface PlacedSegment {
  fixtureId: string;
  segment: AudioSegment;
  /** Where the speech sits in the built file, in seconds from the start of capture. */
  startSec: number;
  endSec: number;
}

export interface BuiltAudio {
  name: string;
  /** Absolute path, for the launch argument. Never print it unscrubbed. */
  path: string;
  sampleRate: number;
  durationSec: number;
  segments: PlacedSegment[];
}

let manifest: Map<string, AudioFixture> | null = null;

export function audioFixture(id: string): AudioFixture {
  manifest ??= new Map(loadAudioManifest().fixtures.map((fixture) => [fixture.id, fixture]));
  const found = manifest.get(id);
  if (!found) throw new Error(`No audio fixture with id "${id}" in tests/fixtures/audio/manifest.json`);
  return found;
}

/** The one spoken segment of an utterance fixture. */
export function onlySegment(id: string): AudioSegment {
  const fixture = audioFixture(id);
  const [segment, ...rest] = fixture.segments;
  if (!segment || rest.length > 0) throw new Error(`Fixture "${id}" does not hold exactly one segment`);
  return segment;
}

/** Linear-interpolation upsampling by an integer factor. Good enough for speech below 8 kHz. */
function upsample(input: Int16Array, factor: number): Int16Array {
  if (factor === 1) return input;
  const out = new Int16Array(input.length * factor);
  for (let i = 0; i < input.length; i += 1) {
    const a = input[i] ?? 0;
    const b = input[i + 1] ?? a;
    for (let k = 0; k < factor; k += 1) out[i * factor + k] = Math.round(a + ((b - a) * k) / factor);
  }
  return out;
}

/** A canonical 44-byte-header PCM16 mono WAV. */
export function encodeWav(samples: Int16Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i += 1) buffer.writeInt16LE(samples[i] ?? 0, 44 + i * 2);
  return buffer;
}

/**
 * The hygiene check greps test-results/ for the four characters every Google key starts with.
 * Random PCM bytes can spell them by chance; nudge one sample by one step until they do not.
 */
const KEY_PREFIX = Buffer.from([0x41, 0x49, 0x7a, 0x61]);
function avoidKeyPrefix(buffer: Buffer): void {
  for (let found = buffer.indexOf(KEY_PREFIX, 44); found !== -1; found = buffer.indexOf(KEY_PREFIX, 44)) {
    const sampleOffset = found - ((found - 44) % 2);
    const value = buffer.readInt16LE(sampleOffset);
    buffer.writeInt16LE(value < 32767 ? value + 1 : value - 1, sampleOffset);
  }
}

const built = new Map<string, BuiltAudio>();

/**
 * Build (once per worker) a WAV from silences and fixtures, at 16 kHz or upsampled to 48 kHz.
 * Each fixture is used whole, including its own short lead-in and tail.
 */
export function buildMicAudio(name: string, parts: AudioPart[], options: { sampleRate?: 16_000 | 48_000 } = {}): BuiltAudio {
  const sampleRate = options.sampleRate ?? FIXTURE_RATE;
  const key = `${name}@${sampleRate}`;
  const cached = built.get(key);
  if (cached) return cached;

  const chunks: Int16Array[] = [];
  const segments: PlacedSegment[] = [];
  let length = 0;
  for (const part of parts) {
    if ('silence' in part) {
      const chunk = new Int16Array(Math.round(part.silence * FIXTURE_RATE));
      chunks.push(chunk);
      length += chunk.length;
      continue;
    }
    const fixture = audioFixture(part.fixture);
    const samples = wavSamples(readFixture(`audio/${fixture.file}`));
    const offsetSec = length / FIXTURE_RATE;
    for (const segment of fixture.segments) {
      segments.push({
        fixtureId: fixture.id,
        segment,
        startSec: offsetSec + segment.startSec,
        endSec: offsetSec + segment.endSec,
      });
    }
    chunks.push(samples);
    length += samples.length;
  }

  const joined = new Int16Array(length);
  let at = 0;
  for (const chunk of chunks) {
    joined.set(chunk, at);
    at += chunk.length;
  }
  const samples = upsample(joined, sampleRate / FIXTURE_RATE);
  const wav = encodeWav(samples, sampleRate);
  avoidKeyPrefix(wav);

  mkdirSync(AUDIO_DIR, { recursive: true });
  const path = resolve(AUDIO_DIR, `${name}-${sampleRate / 1000}k.wav`);
  writeFileSync(path, wav);
  const result: BuiltAudio = { name, path, sampleRate, durationSec: length / FIXTURE_RATE, segments };
  built.set(key, result);
  return result;
}

/** A file of digital silence, for launches that must not hear anything (and never the real microphone). */
export function silentMicAudio(): BuiltAudio {
  return buildMicAudio('silence', [{ silence: 2 }]);
}

/** The placed segment for a fixture in a built file (the first one, when it occurs twice). */
export function placed(audio: BuiltAudio, fixtureId: string): PlacedSegment {
  const found = audio.segments.find((segment) => segment.fixtureId === fixtureId);
  if (!found) throw new Error(`Fixture "${fixtureId}" is not part of ${audio.name}`);
  return found;
}
