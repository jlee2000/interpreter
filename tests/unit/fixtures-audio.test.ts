// Checks the generated speech fixtures in tests/fixtures/audio against their manifest.
// Regenerate them with: npx tsx scripts/fixtures/gen-audio.ts

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AudioFixture, AudioManifest, AudioSegment } from '../lib/types';

const AUDIO_DIR = fileURLToPath(new URL('../fixtures/audio/', import.meta.url));
const SAMPLE_RATE = 16000;
const TOLERANCE_SEC = 0.05;
const REQUIRED_CATEGORIES = [
  'greeting',
  'question',
  'numbers-price',
  'date-time',
  'place-name',
  'long',
  'casual',
  'polite',
  'interjection',
];
/** A segment quieter than this (RMS, dBFS) means `say` failed or wrote silence. */
const SPEECH_RMS_FLOOR_DB = -40;

const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const LATIN = /[A-Za-z]/;

const manifest = JSON.parse(readFileSync(join(AUDIO_DIR, 'manifest.json'), 'utf8')) as AudioManifest;
const byKind = (kind: AudioFixture['kind']) => manifest.fixtures.filter((f) => f.kind === kind);

interface Wav {
  header: Buffer;
  samples: Int16Array;
  fileBytes: number;
}

const wavCache = new Map<string, Wav>();
function loadWav(fixture: AudioFixture): Wav {
  const cached = wavCache.get(fixture.file);
  if (cached) return cached;
  const buf = readFileSync(join(AUDIO_DIR, fixture.file));
  const count = Math.max(0, Math.floor((buf.length - 44) / 2));
  const samples = new Int16Array(count);
  for (let i = 0; i < count; i++) samples[i] = buf.readInt16LE(44 + i * 2);
  const wav = { header: buf.subarray(0, 44), samples, fileBytes: buf.length };
  wavCache.set(fixture.file, wav);
  return wav;
}

const toSample = (sec: number) => Math.round(sec * SAMPLE_RATE);

function rmsDb(samples: Int16Array, start = 0, end = samples.length): number {
  let sum = 0;
  for (let i = start; i < end; i++) {
    const v = (samples[i] ?? 0) / 32768;
    sum += v * v;
  }
  const r = end > start ? Math.sqrt(sum / (end - start)) : 0;
  return 20 * Math.log10(Math.max(r, 1e-12));
}

function maxAbs(samples: Int16Array, start = 0, end = samples.length): number {
  let p = 0;
  for (let i = start; i < end; i++) p = Math.max(p, Math.abs(samples[i] ?? 0));
  return p;
}

/** The normalisation the transcript comparison uses: no punctuation, no whitespace, lower case. */
const normalise = (s: string) => s.toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '');

describe('audio manifest', () => {
  it('declares 16 kHz and a generator', () => {
    expect(manifest.sampleRate).toBe(16000);
    expect(manifest.generatedWith).toMatch(/gen-audio/);
  });

  it('has unique ids that match their file names, and no stray WAV files', () => {
    const ids = manifest.fixtures.map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const f of manifest.fixtures) expect(f.file).toBe(`${f.id}.wav`);
    const onDisk = readdirSync(AUDIO_DIR).filter((n) => n.endsWith('.wav')).sort();
    expect(onDisk).toEqual(manifest.fixtures.map((f) => f.file).sort());
  });
});

describe.each(manifest.fixtures.map((f) => [f.id, f] as const))('fixture %s', (_id, fixture) => {
  it('exists and is a 44-byte-header PCM WAV at 16000 Hz, mono, 16-bit', () => {
    expect(existsSync(join(AUDIO_DIR, fixture.file))).toBe(true);
    const { header, fileBytes } = loadWav(fixture);
    expect(header.toString('ascii', 0, 4)).toBe('RIFF');
    expect(header.readUInt32LE(4)).toBe(fileBytes - 8);
    expect(header.toString('ascii', 8, 12)).toBe('WAVE');
    expect(header.toString('ascii', 12, 16)).toBe('fmt ');
    expect(header.readUInt32LE(16)).toBe(16);
    expect(header.readUInt16LE(20)).toBe(1); // PCM
    expect(header.readUInt16LE(22)).toBe(1); // mono
    expect(header.readUInt32LE(24)).toBe(16000);
    expect(header.readUInt32LE(28)).toBe(32000);
    expect(header.readUInt16LE(32)).toBe(2);
    expect(header.readUInt16LE(34)).toBe(16);
    expect(header.toString('ascii', 36, 40)).toBe('data');
    expect(header.readUInt32LE(40)).toBe(fileBytes - 44);
  });

  it('has a durationSec that matches the file', () => {
    const actual = loadWav(fixture).samples.length / SAMPLE_RATE;
    expect(Math.abs(fixture.durationSec - actual)).toBeLessThanOrEqual(TOLERANCE_SEC);
  });

  it('has ordered segments inside the file with text and a reference translation', () => {
    let previousEnd = 0;
    for (const s of fixture.segments) {
      expect(s.text.trim()).not.toBe('');
      expect(s.referenceTranslation.trim()).not.toBe('');
      expect(s.startSec).toBeGreaterThanOrEqual(previousEnd);
      expect(s.endSec).toBeGreaterThan(s.startSec);
      expect(s.endSec).toBeLessThanOrEqual(fixture.durationSec + TOLERANCE_SEC);
      previousEnd = s.endSec;
    }
  });

  it('writes each segment in its own language and translates it into the other', () => {
    for (const s of fixture.segments) {
      if (s.language === 'ja') {
        expect(s.text).toMatch(JAPANESE);
        expect(s.referenceTranslation).not.toMatch(JAPANESE);
        expect(s.referenceTranslation).toMatch(LATIN);
      } else {
        expect(s.text).not.toMatch(JAPANESE);
        expect(s.text).toMatch(LATIN);
        expect(s.referenceTranslation).toMatch(JAPANESE);
      }
    }
  });

  it('lists only accepted transcripts that differ from the text by more than punctuation', () => {
    for (const s of fixture.segments) {
      const variants = (s.acceptedTranscripts ?? []).map(normalise);
      for (const v of variants) expect(v).not.toBe('');
      expect(new Set([normalise(s.text), ...variants]).size).toBe(variants.length + 1);
    }
  });

  it('has audible speech in every segment', () => {
    const { samples } = loadWav(fixture);
    for (const s of fixture.segments) {
      const level = rmsDb(samples, toSample(s.startSec), toSample(s.endSec));
      expect(level, `${fixture.id} "${s.text}"`).toBeGreaterThan(SPEECH_RMS_FLOOR_DB);
    }
  });
});

describe('utterances', () => {
  const utterances = byKind('utterance');
  const one = (f: AudioFixture): AudioSegment => {
    expect(f.segments).toHaveLength(1);
    return f.segments[0] as AudioSegment;
  };

  it.each(['ja', 'en'] as const)('has at least 12 %s utterances covering every required category', (lang) => {
    const mine = utterances.filter((f) => f.language === lang);
    expect(mine.length).toBeGreaterThanOrEqual(12);
    const categories = new Set(mine.map((f) => f.category));
    for (const c of REQUIRED_CATEGORIES) expect(categories, `${lang} ${c}`).toContain(c);
  });

  it('are single segments in the fixture language, made with a voice', () => {
    for (const f of utterances) {
      expect(one(f).language).toBe(f.language);
      expect(f.id).toBe(`${f.language}-${f.category}`);
      expect(f.voices.length).toBeGreaterThan(0);
    }
  });

  it('have about 0.3 s of leading digital silence and 0.8 s of trailing silence', () => {
    for (const f of utterances) {
      const s = one(f);
      expect(Math.abs(s.startSec - 0.3), f.id).toBeLessThanOrEqual(TOLERANCE_SEC);
      expect(Math.abs(f.durationSec - s.endSec - 0.8), f.id).toBeLessThanOrEqual(TOLERANCE_SEC);
      const { samples } = loadWav(f);
      expect(maxAbs(samples, 0, toSample(s.startSec)), f.id).toBe(0);
      expect(maxAbs(samples, toSample(s.endSec) + 1), f.id).toBe(0);
    }
  });

  it('include long sentences that last over 20 seconds of speech', () => {
    const long = utterances.filter((f) => f.category === 'long');
    expect(long.map((f) => f.language).sort()).toEqual(['en', 'ja']);
    for (const f of long) {
      const s = one(f);
      expect(f.durationSec).toBeGreaterThan(20);
      expect(s.endSec - s.startSec, f.id).toBeGreaterThan(20);
    }
  });

  it('use a single word for the interjections', () => {
    for (const f of utterances.filter((u) => u.category === 'interjection')) {
      const text = normalise(one(f).text);
      if (f.language === 'en') expect(one(f).text.trim().split(/\s+/)).toHaveLength(1);
      else expect(text.length).toBeLessThanOrEqual(6);
    }
  });
});

describe('dialogues', () => {
  const dialogues = byKind('dialogue');

  it('has three of them, starting in both languages', () => {
    expect(dialogues).toHaveLength(3);
    expect(new Set(dialogues.map((d) => d.segments[0]?.language))).toEqual(new Set(['ja', 'en']));
  });

  it.each(dialogues.map((d) => [d.id, d] as const))(
    '%s alternates languages with exactly 1.0 s of silence between turns',
    (_id, d) => {
      expect(d.language).toBe('mixed');
      expect(d.voices.length).toBeGreaterThanOrEqual(2);
      expect(d.segments.length).toBeGreaterThanOrEqual(4);
      expect(d.segments.length).toBeLessThanOrEqual(6);
      const { samples } = loadWav(d);
      const first = d.segments[0] as AudioSegment;
      const last = d.segments[d.segments.length - 1] as AudioSegment;
      expect(Math.abs(first.startSec - 0.3)).toBeLessThanOrEqual(TOLERANCE_SEC);
      expect(Math.abs(d.durationSec - last.endSec - 1.0)).toBeLessThanOrEqual(TOLERANCE_SEC);
      for (let i = 1; i < d.segments.length; i++) {
        const prev = d.segments[i - 1] as AudioSegment;
        const next = d.segments[i] as AudioSegment;
        expect(next.language).not.toBe(prev.language);
        expect(Math.abs(next.startSec - prev.endSec - 1.0)).toBeLessThanOrEqual(TOLERANCE_SEC);
        // The gap is digital silence, so a VAD sees a clean turn boundary.
        expect(maxAbs(samples, toSample(prev.endSec) + 1, toSample(next.startSec) - 1)).toBe(0);
      }
    },
  );
});

describe('speech over background noise', () => {
  const noisy = byKind('noise');

  it('includes a Japanese utterance with an SNR of 15 to 20 dB', () => {
    const ja = noisy.find((f) => f.language === 'ja');
    expect(ja).toBeDefined();
    expect(ja?.snrDb).toBeGreaterThanOrEqual(15);
    expect(ja?.snrDb).toBeLessThanOrEqual(20);
  });

  it.each(noisy.map((f) => [f.id, f] as const))('%s has noise throughout, at about the stated SNR', (_id, f) => {
    expect(f.snrDb).toBeTypeOf('number');
    expect(f.segments).toHaveLength(1);
    const s = f.segments[0] as AudioSegment;
    const { samples } = loadWav(f);
    const noiseDb = rmsDb(samples, 0, toSample(s.startSec));
    const tailDb = rmsDb(samples, toSample(s.endSec), samples.length);
    const speechDb = rmsDb(samples, toSample(s.startSec), toSample(s.endSec));
    expect(noiseDb).toBeGreaterThan(-50);
    expect(tailDb).toBeGreaterThan(-50);
    // Speech plus noise over noise alone; loose because the noise level wanders a little.
    expect(Math.abs(speechDb - noiseDb - (f.snrDb ?? 0))).toBeLessThan(4);
  });
});

describe('silence', () => {
  const silent = byKind('silence');
  const get = (id: string): AudioFixture => {
    const f = silent.find((x) => x.id === id);
    expect(f, id).toBeDefined();
    return f as AudioFixture;
  };

  it('silence.wav is 10 s of digital zeros with no segments', () => {
    const f = get('silence');
    expect(f.language).toBe('none');
    expect(f.segments).toEqual([]);
    expect(Math.abs(f.durationSec - 10)).toBeLessThanOrEqual(TOLERANCE_SEC);
    expect(maxAbs(loadWav(f).samples)).toBe(0);
  });

  it('silence-room.wav is 10 s of very faint noise around -60 dBFS', () => {
    const f = get('silence-room');
    expect(f.segments).toEqual([]);
    expect(Math.abs(f.durationSec - 10)).toBeLessThanOrEqual(TOLERANCE_SEC);
    const { samples } = loadWav(f);
    expect(maxAbs(samples)).toBeGreaterThan(0);
    expect(maxAbs(samples)).toBeLessThan(32768 * 10 ** (-40 / 20));
    const level = rmsDb(samples);
    expect(level).toBeGreaterThan(-66);
    expect(level).toBeLessThan(-54);
  });
});
