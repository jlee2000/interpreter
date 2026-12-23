// Generates the speech fixtures for the acceptance tests (AT-4, AT-5, AT-7).
//
//   npx tsx scripts/fixtures/gen-audio.ts
//
// Needs macOS `say` and `afconvert`. Writes 16 kHz, mono, 16-bit PCM WAV files and
// tests/fixtures/audio/manifest.json (shape: AudioManifest in tests/lib/types.ts).
// Speech is synthesised, converted with afconvert, then trimmed, levelled, padded,
// concatenated and mixed with seeded noise in TypeScript, so a rerun on the same
// machine produces the same text, structure and (in practice) the same samples.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  AudioFixture,
  AudioManifest,
  AudioSegment,
  FixtureLanguage,
} from '../../tests/lib/types';
import {
  DIALOGUES,
  DIGITAL_SILENCE,
  NOISE,
  REQUIRED_CATEGORIES,
  ROOM_TONE,
  UTTERANCES,
  type Line,
  type VoiceRole,
} from './audio/content';
import {
  activeRms,
  ampToDb,
  concat,
  dbToAmp,
  normalise,
  peak,
  pinkNoise,
  rms,
  silence,
  trimSilence,
} from './audio/dsp';
import { encodeWav, readWav, toInt16 } from './audio/wav';

const SAMPLE_RATE = 16000;
const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const OUT_DIR = join(ROOT, 'tests/fixtures/audio');
const TMP_DIR = join(OUT_DIR, '.tmp');

// Padding, in seconds.
const UTTERANCE_LEAD = 0.3;
const UTTERANCE_TAIL = 0.8;
const DIALOGUE_LEAD = 0.3;
const DIALOGUE_GAP = 1.0;
const DIALOGUE_TAIL = 1.0;
const NOISE_LEAD = 1.0;
const NOISE_TAIL = 1.0;

// Levels, in dBFS.
const SPEECH_LEVEL_DB = -20; // active speech level after normalisation
const PEAK_LIMIT_DB = -1;
const MIN_RAW_SPEECH_DB = -50; // below this the synthesiser failed
const LONG_MIN_SEC = 20;

/** Voice preferences per language, most natural first. Only installed voices are used. */
const VOICE_PREFERENCES: Record<FixtureLanguage, Record<VoiceRole, string[]>> = {
  ja: { main: ['Kyoko', 'Otoya'], alt: ['Otoya', 'Kyoko'] },
  en: { main: ['Samantha', 'Ava', 'Allison', 'Alex'], alt: ['Daniel', 'Alex', 'Samantha'] },
};

const LOCALE: Record<FixtureLanguage, string> = { ja: 'ja_JP', en: 'en_US' };

class GenerationError extends Error {}

function fail(message: string): never {
  throw new GenerationError(message);
}

/** Parses `say -v '?'` into voice names (without the "(English (US))" suffix) and locales. */
function installedVoices(): Map<string, string> {
  let listing: string;
  try {
    listing = execFileSync('say', ['-v', '?'], { encoding: 'utf8' });
  } catch (err) {
    fail(`macOS \`say\` is not available: ${(err as Error).message}`);
  }
  const voices = new Map<string, string>();
  for (const line of listing.split('\n')) {
    const m = /^(.+?)\s+([a-z]{2,3}_[A-Z0-9]{2,3})\s+#/.exec(line);
    if (!m?.[1] || !m[2]) continue;
    const name = m[1].replace(/\s*\(.*\)\s*$/, '').trim();
    if (!voices.has(name)) voices.set(name, m[2]);
  }
  return voices;
}

function pickVoices(): Record<FixtureLanguage, Record<VoiceRole, string>> {
  const installed = installedVoices();
  const pick = (lang: FixtureLanguage, role: VoiceRole): string => {
    const english = lang === 'en';
    const found = VOICE_PREFERENCES[lang][role].find((name) => {
      const locale = installed.get(name);
      // The second English voice may be any English locale, for accent variety.
      return locale === LOCALE[lang] || (english && role === 'alt' && locale?.startsWith('en_'));
    });
    if (!found) {
      fail(`no ${LOCALE[lang]} voice found among ${VOICE_PREFERENCES[lang][role].join(', ')}`);
    }
    return found;
  };
  return {
    ja: { main: pick('ja', 'main'), alt: pick('ja', 'alt') },
    en: { main: pick('en', 'main'), alt: pick('en', 'alt') },
  };
}

function checkAfconvert(): void {
  try {
    execFileSync('afconvert', ['-h'], { stdio: 'ignore' });
  } catch (err) {
    // afconvert -h exits non-zero on some versions; only a missing binary is fatal.
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') fail('macOS `afconvert` is not available');
  }
}

let tmpCounter = 0;

/** Synthesises one line and returns the trimmed, levelled clip. */
function synthesise(voice: string, line: Line, label: string): Float32Array {
  const stem = `clip-${String(++tmpCounter).padStart(3, '0')}`;
  const aiff = join(TMP_DIR, `${stem}.aiff`);
  const wav = join(TMP_DIR, `${stem}.wav`);
  execFileSync('say', ['-v', voice, '-o', aiff, line.speak ?? line.text]);
  execFileSync('afconvert', ['-f', 'WAVE', '-d', `LEI16@${SAMPLE_RATE}`, '-c', '1', aiff, wav]);
  const audio = readWav(readFileSync(wav));
  if (audio.sampleRate !== SAMPLE_RATE) fail(`${label}: afconvert gave ${audio.sampleRate} Hz`);
  const trimmed = trimSilence(audio.samples, SAMPLE_RATE);
  if (!trimmed) fail(`${label}: \`say\` produced silence`);
  const level = ampToDb(activeRms(trimmed, SAMPLE_RATE));
  if (level < MIN_RAW_SPEECH_DB) fail(`${label}: speech level ${level.toFixed(1)} dBFS is too low`);
  return normalise(trimmed, SAMPLE_RATE, SPEECH_LEVEL_DB, PEAK_LIMIT_DB);
}

const sec = (samples: number): number => Math.round((samples / SAMPLE_RATE) * 10000) / 10000;

/** How the acceptance tests compare transcripts: no punctuation or whitespace, lower case. */
const comparable = (s: string): string => s.toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '');

/** Listed variants plus the spoken form, minus any that compare equal to the text or each other. */
function acceptedTranscripts(line: Line): string[] {
  const seen = new Set([comparable(line.text)]);
  const out: string[] = [];
  for (const v of [...(line.acceptedTranscripts ?? []), ...(line.speak ? [line.speak] : [])]) {
    const key = comparable(v);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(v);
    }
  }
  return out;
}

function segment(line: Line, startSample: number, endSample: number): AudioSegment {
  const accepted = acceptedTranscripts(line);
  return {
    language: line.language,
    text: line.text,
    ...(accepted.length ? { acceptedTranscripts: accepted } : {}),
    referenceTranslation: line.referenceTranslation,
    startSec: sec(startSample),
    endSec: sec(endSample),
  };
}

function writeFixture(id: string, samples: Float32Array): { file: string; durationSec: number } {
  const file = `${id}.wav`;
  writeFileSync(join(OUT_DIR, file), encodeWav(samples, SAMPLE_RATE));
  return { file, durationSec: Math.round((samples.length / SAMPLE_RATE) * 1000) / 1000 };
}

function cleanOutputs(): void {
  mkdirSync(OUT_DIR, { recursive: true });
  for (const name of readdirSync(OUT_DIR)) {
    if (name.endsWith('.wav') || name === 'manifest.json') rmSync(join(OUT_DIR, name));
  }
  rmSync(TMP_DIR, { recursive: true, force: true });
  mkdirSync(TMP_DIR, { recursive: true });
}

function checkContent(): void {
  const ids = new Set<string>();
  for (const lang of ['ja', 'en'] as const) {
    const mine = UTTERANCES.filter((u) => u.language === lang);
    if (mine.length < 12) fail(`only ${mine.length} ${lang} utterances; need 12`);
    for (const category of REQUIRED_CATEGORIES) {
      if (!mine.some((u) => u.category === category)) fail(`${lang} is missing ${category}`);
    }
    for (const u of mine) {
      const id = `${lang}-${u.category}`;
      if (ids.has(id)) fail(`duplicate utterance id ${id}`);
      ids.add(id);
    }
  }
  for (const line of [...UTTERANCES, ...DIALOGUES.flatMap((d) => d.turns)]) {
    for (const v of line.acceptedTranscripts ?? []) {
      if (comparable(v) === comparable(line.text)) {
        fail(`accepted transcript differs from its text only by punctuation: ${v}`);
      }
    }
  }
}

function main(): void {
  if (process.platform !== 'darwin') fail('needs macOS (`say` and `afconvert`)');
  checkContent();
  checkAfconvert();
  const voices = pickVoices();
  cleanOutputs();

  const fixtures: AudioFixture[] = [];
  const clean = new Map<string, { clip: Float32Array; line: Line; voice: string }>();

  // Utterances: lead, speech, tail.
  for (const u of UTTERANCES) {
    const id = `${u.language}-${u.category}`;
    const voice = voices[u.language].main;
    const clip = synthesise(voice, u, id);
    if (u.category === 'long' && clip.length / SAMPLE_RATE <= LONG_MIN_SEC) {
      fail(`${id} lasts ${(clip.length / SAMPLE_RATE).toFixed(2)} s; it must exceed ${LONG_MIN_SEC} s`);
    }
    clean.set(id, { clip, line: u, voice });
    const lead = silence(UTTERANCE_LEAD, SAMPLE_RATE);
    const samples = concat([lead, clip, silence(UTTERANCE_TAIL, SAMPLE_RATE)]);
    fixtures.push({
      id,
      ...writeFixture(id, samples),
      kind: 'utterance',
      language: u.language,
      category: u.category,
      segments: [segment(u, lead.length, lead.length + clip.length)],
      voices: [voice],
    });
  }

  // Dialogues: lead, turn, exactly one second of digital silence, turn, ..., tail.
  for (const d of DIALOGUES) {
    const parts: Float32Array[] = [silence(DIALOGUE_LEAD, SAMPLE_RATE)];
    let cursor = parts[0]?.length ?? 0;
    const segments: AudioSegment[] = [];
    const used: string[] = [];
    d.turns.forEach((turn, i) => {
      if (i > 0) {
        const gap = silence(DIALOGUE_GAP, SAMPLE_RATE);
        parts.push(gap);
        cursor += gap.length;
      }
      const voice = voices[turn.language][d.voices[turn.language]];
      if (!used.includes(voice)) used.push(voice);
      const clip = synthesise(voice, turn, `${d.id} turn ${i + 1}`);
      parts.push(clip);
      segments.push(segment(turn, cursor, cursor + clip.length));
      cursor += clip.length;
    });
    parts.push(silence(DIALOGUE_TAIL, SAMPLE_RATE));
    fixtures.push({
      id: d.id,
      ...writeFixture(d.id, concat(parts)),
      kind: 'dialogue',
      language: 'mixed',
      category: d.category,
      segments,
      voices: used,
    });
  }

  // Speech over pink noise. SNR = active speech level of the clean clip over noise RMS.
  for (const n of NOISE) {
    const source = clean.get(n.sourceId);
    if (!source) fail(`${n.id}: unknown source ${n.sourceId}`);
    const lead = silence(NOISE_LEAD, SAMPLE_RATE);
    const speech = concat([lead, source.clip, silence(NOISE_TAIL, SAMPLE_RATE)]);
    const speechLevel = activeRms(source.clip, SAMPLE_RATE);
    const noise = pinkNoise(speech.length, n.seed);
    const noiseGain = speechLevel / dbToAmp(n.snrDb);
    let mixed = speech.map((v, i) => v + (noise[i] ?? 0) * noiseGain);
    let scale = 1;
    const p = peak(mixed);
    if (p > dbToAmp(PEAK_LIMIT_DB)) {
      scale = dbToAmp(PEAK_LIMIT_DB) / p;
      mixed = mixed.map((v) => v * scale);
    }
    // Measure the SNR that actually landed in the file, after scaling.
    const noiseOnly = noise.map((v) => toInt16(v * noiseGain * scale) / 32768);
    const snrDb = Math.round(ampToDb((speechLevel * scale) / rms(noiseOnly)) * 10) / 10;
    fixtures.push({
      id: n.id,
      ...writeFixture(n.id, mixed),
      kind: 'noise',
      language: source.line.language,
      category: 'background-noise',
      segments: [segment(source.line, lead.length, lead.length + source.clip.length)],
      voices: [source.voice],
      snrDb,
    });
  }

  // Ten seconds of digital zeros, and ten seconds of very faint room tone.
  fixtures.push({
    id: DIGITAL_SILENCE.id,
    ...writeFixture(DIGITAL_SILENCE.id, silence(DIGITAL_SILENCE.seconds, SAMPLE_RATE)),
    kind: 'silence',
    language: 'none',
    category: 'silence',
    segments: [],
    voices: [],
  });
  const room = pinkNoise(Math.round(ROOM_TONE.seconds * SAMPLE_RATE), ROOM_TONE.seed).map(
    (v) => v * dbToAmp(ROOM_TONE.levelDb),
  );
  fixtures.push({
    id: ROOM_TONE.id,
    ...writeFixture(ROOM_TONE.id, room),
    kind: 'silence',
    language: 'none',
    category: 'room-tone',
    segments: [],
    voices: [],
  });

  const allVoices = [...new Set(fixtures.flatMap((f) => f.voices))];
  const manifest: AudioManifest = {
    generatedWith:
      `scripts/fixtures/gen-audio.ts: macOS say (${allVoices.join(', ')}) and afconvert to ` +
      `${SAMPLE_RATE} Hz mono 16-bit PCM; speech trimmed and levelled to ${SPEECH_LEVEL_DB} dBFS ` +
      'active speech level; seeded pink noise',
    sampleRate: SAMPLE_RATE,
    fixtures,
  };
  writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  rmSync(TMP_DIR, { recursive: true, force: true });

  const total = fixtures.reduce((s, f) => s + f.durationSec, 0);
  console.log(
    `gen-audio: wrote ${fixtures.length} fixtures (${total.toFixed(1)} s of audio) ` +
      `to tests/fixtures/audio with voices ${allVoices.join(', ')}`,
  );
}

try {
  main();
} catch (err) {
  rmSync(TMP_DIR, { recursive: true, force: true });
  if (!(err instanceof GenerationError)) throw err;
  console.error(`gen-audio: ${err.message}`);
  process.exitCode = 1;
}
