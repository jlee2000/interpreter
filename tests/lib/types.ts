// Shared shapes for test fixtures and acceptance-test results.
// Fixture generators write manifests in these shapes; acceptance tests read them.

// ---------- Audio fixtures: tests/fixtures/audio/manifest.json ----------

export type FixtureLanguage = 'ja' | 'en';

export interface AudioSegment {
  language: FixtureLanguage;
  /** Exact text that was synthesised. */
  text: string;
  /** Other spellings a correct transcript may use (digits for numerals, kana for kanji and so on). */
  acceptedTranscripts?: string[];
  /** Reference translation into the other language of the pair, used by the judge. */
  referenceTranslation: string;
  /** Position of this segment inside the file, in seconds. */
  startSec: number;
  endSec: number;
}

export interface AudioFixture {
  /** Stable id, also the file stem: `ja-greeting`, `dialogue-1`, `silence`. */
  id: string;
  /** Path relative to tests/fixtures/audio/. 16 kHz, mono, 16-bit PCM WAV. */
  file: string;
  kind: 'utterance' | 'dialogue' | 'noise' | 'silence';
  /** `mixed` for dialogues, `none` for silence. */
  language: FixtureLanguage | 'mixed' | 'none';
  /** greeting, question, numbers-price, date-time, place-name, long, casual, polite, interjection, ... */
  category: string;
  durationSec: number;
  /** One entry for an utterance, several for a dialogue, none for silence. */
  segments: AudioSegment[];
  /** The `say` voice or voices used. */
  voices: string[];
  /** Signal-to-noise ratio in dB for the noise fixture. */
  snrDb?: number;
}

export interface AudioManifest {
  generatedWith: string;
  sampleRate: 16000;
  fixtures: AudioFixture[];
}

// ---------- Screenshot fixtures: tests/fixtures/screens/manifest.json ----------

export interface ScreenMessage {
  /** Left-side bubbles are `them`, right-side bubbles are `me`. */
  side: 'them' | 'me';
  /** Exact text in the bubble, with line breaks as `\n`. */
  text: string;
  referenceEnglish: string;
}

export interface ScreenFixture {
  id: string;
  /** Path relative to tests/fixtures/screens/. PNG. */
  file: string;
  theme: 'light' | 'dark';
  /** CSS pixels of the viewport that was captured. */
  width: number;
  height: number;
  deviceScaleFactor: number;
  /** emoji, long, multiline, ... */
  features: string[];
  /** Every message visible in the image, top to bottom. */
  messages: ScreenMessage[];
}

export interface ScreenManifest {
  generatedWith: string;
  fixtures: ScreenFixture[];
}

// ---------- Text fixtures: tests/fixtures/text/*.json ----------

/** AT-1: one partner-language chat message to translate into English. */
export interface TextMessageFixture {
  id: string;
  text: string;
  referenceEnglish: string;
  /** slang, emoji, particle, polite, ... */
  features: string[];
  /** What a reader must not miss, for the judge. */
  mustConvey?: string;
}

/** AT-3: one English input to turn into a partner-language reply. */
export interface ReplyFixture {
  id: string;
  english: string;
}

/** A pasted thread for Read-from-text: speaker labels are part of the pasted text. */
export interface PastedThreadFixture {
  id: string;
  pasted: string;
  messages: Array<{ speaker: 'them' | 'me' | 'unknown'; text: string; referenceEnglish: string }>;
}

// ---------- Acceptance-test results: verification/results.json ----------

export type AtStatus = 'PASS' | 'FAIL' | 'NOT RUN';

export interface AtFailure {
  /** Fixture id or a short description of the input. */
  input: string;
  expected: string;
  actual: string;
  reason?: string;
}

export interface AtResult {
  id: string;
  title: string;
  status: AtStatus;
  /** One line, with the numbers that decide the status. */
  summary: string;
  metrics: Record<string, number | string | boolean>;
  failures: AtFailure[];
  /** Paths, relative to the project root, of saved evidence. */
  evidence: string[];
  startedAt: string;
  durationMs: number;
  /** Why the test did not run, with the exact error. */
  notRunReason?: string;
}
