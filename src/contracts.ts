/**
 * Shared contracts. Every module is written against the types in this file.
 * Owned by the orchestrator: builders report a needed change instead of editing it.
 *
 * Conventions used throughout:
 * - Microphone audio is 16 kHz mono 16-bit PCM in `Int16Array` frames.
 * - Translated audio from the Live API is 24 kHz mono 16-bit PCM in `Int16Array` chunks.
 * - "home" is the user's own language (English). "partner" is the other language of the pair.
 * - Every `on...` subscription returns an `Unsubscribe` function.
 */

export type Unsubscribe = () => void;

// ---------------------------------------------------------------------------
// Languages
// ---------------------------------------------------------------------------

/** BCP-47 primary language tag: `en`, `ja`, `ko`. */
export type LanguageCode = string;

export type Register = 'casual' | 'polite' | 'formal';

export interface LanguageConfig {
  code: LanguageCode;
  /** English name: `Japanese`. */
  name: string;
  /** Name in the language itself: `日本語`. */
  nativeName: string;
  /** Locale for `speechSynthesis`: `ja-JP`. */
  speechLocale: string;
  /** Romanisation shown under lines in this language, or null when the script is already Latin. */
  reading: { name: string; instruction: string } | null;
  /** What each register means in this language, written for a prompt. */
  registers: Record<Register, string>;
  /** Wording for the two speaker roles when a pasted chat labels them, used as prompt hints. */
  chatLabels?: { them: string[]; me: string[] };
}

// ---------------------------------------------------------------------------
// Settings and the API key
// ---------------------------------------------------------------------------

/** `auto` means Live with automatic fallback to Standard. */
export type EngineChoice = 'auto' | 'live' | 'standard';

export interface Settings {
  partnerLanguage: LanguageCode;
  register: Register;
  engine: EngineChoice;
  speechOutput: boolean;
  showReadings: boolean;
}

export interface SettingsStore {
  get(): Settings;
  set(patch: Partial<Settings>): void;
  subscribe(listener: (settings: Settings) => void): Unsubscribe;
}

/** The Gemini key. Stored in this browser's localStorage only. */
export interface KeyStore {
  get(): string | null;
  set(key: string): void;
  clear(): void;
  subscribe(listener: (key: string | null) => void): Unsubscribe;
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type GeminiErrorKind =
  | 'no-key' // no key has been entered
  | 'bad-key' // the API rejected the key
  | 'quota' // quota exhausted or billing problem: retrying will not help today
  | 'rate-limit' // HTTP 429 that a short wait can clear
  | 'offline' // the device has no network
  | 'network' // the request failed in transit
  | 'model-unavailable' // model not found or not available to this key
  | 'blocked' // the model refused or the safety filter blocked the content
  | 'bad-response' // the response did not match the expected shape
  | 'aborted' // cancelled by the caller
  | 'unknown';

export class GeminiError extends Error {
  readonly kind: GeminiErrorKind;
  readonly status?: number;
  constructor(kind: GeminiErrorKind, message: string, options?: { status?: number; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'GeminiError';
    this.kind = kind;
    if (options?.status !== undefined) this.status = options.status;
  }
}

export type MicErrorKind =
  | 'permission-denied'
  | 'no-device'
  | 'insecure-context' // not HTTPS
  | 'unsupported' // no getUserMedia or no AudioWorklet
  | 'interrupted' // the system took the microphone away (call, another app, route change, screen lock)
  | 'app-updated' // the capture code could not be loaded because a newer build replaced this one
  | 'unknown';

export class MicError extends Error {
  readonly kind: MicErrorKind;
  constructor(kind: MicErrorKind, message: string, options?: { cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'MicError';
    this.kind = kind;
  }
}

// ---------------------------------------------------------------------------
// Gemini: transport (one seam for the browser, tests, caching and counting)
// ---------------------------------------------------------------------------

export type GeminiPart =
  | { text: string }
  | { inlineData: { mimeType: string; /** base64, no data: prefix */ data: string } };

/** Which entry of the model config a request uses. */
export type ModelRole = 'text' | 'vision' | 'audio' | 'judge';

export interface GenerateRequest {
  /** Model ID, taken from the model config. */
  model: string;
  /** System instruction. */
  system?: string;
  /** One user turn. */
  parts: GeminiPart[];
  /** JSON Schema for structured output. When set, `text` in the response is JSON. */
  responseSchema?: Record<string, unknown>;
  temperature?: number;
  /** Thinking setting passed through to the SDK, as recorded in docs/gemini-notes.md. */
  thinking?: Record<string, unknown>;
  maxOutputTokens?: number;
}

export interface GenerateResponse {
  text: string;
  usage?: { inputTokens?: number; outputTokens?: number };
}

/**
 * The only thing that talks to the non-streaming Gemini API.
 * Rejects with `GeminiError`. Never retries on its own except where its implementation says so.
 */
export interface GeminiTransport {
  generate(request: GenerateRequest, signal?: AbortSignal): Promise<GenerateResponse>;
}

/** All model IDs live in one config object (src/gemini/models.ts). */
export interface ModelConfig {
  apiVersion: string;
  liveTranslate: string;
  text: string;
  vision: string;
  audio: string;
  judge: string;
  /** Thinking setting per role, passed as `GenerateRequest.thinking`. */
  thinking: Partial<Record<ModelRole, Record<string, unknown>>>;
}

// ---------------------------------------------------------------------------
// Gemini: the text and audio service used by the features
// ---------------------------------------------------------------------------

export type Speaker = 'them' | 'me' | 'unknown';

export interface ThreadMessage {
  speaker: Speaker;
  /** The message exactly as written. */
  original: string;
  /** English translation. For a message already in English, the same text. */
  english: string;
  /** Present only where tone, slang or ambiguity changes the meaning. */
  note?: string;
}

export interface ReadResult {
  /** One or two sentences. */
  gist: string;
  /** Every message, in order. */
  messages: ThreadMessage[];
}

export interface ImageInput {
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  /** base64, no data: prefix. */
  data: string;
}

export interface GlossItem {
  /** The word or phrase as it appears. */
  surface: string;
  /** Romanised reading, when the language has one. */
  reading?: string;
  /** Meaning in English in this context. */
  meaning: string;
  /** Grammar or usage note, only when useful. */
  note?: string;
}

export interface UtteranceTranslation {
  /** False when the audio held no intelligible speech: the caller shows no row. */
  isSpeech: boolean;
  /** `home.code`, `partner.code`, or `other`. */
  detectedLanguage: LanguageCode | 'other';
  transcript: string;
  /** Into the other language of the pair. */
  translation: string;
  /** Romanised reading of whichever side is in the partner language, when requested and available. */
  reading?: string;
}

export interface CallOptions {
  partner: LanguageConfig;
  signal?: AbortSignal;
}

export interface ReplyOptions extends CallOptions {
  register: Register;
  /** The thread from Read that is on screen, used as context. */
  thread?: ThreadMessage[];
}

export interface GeminiService {
  /** Resolves when the key works. Rejects with `GeminiError` (`bad-key`, `quota`, `offline`, ...). */
  testKey(signal?: AbortSignal): Promise<void>;

  /** Read pasted text in the partner language (or a mix). */
  readText(text: string, options: CallOptions): Promise<ReadResult>;

  /** Read one or more chat screenshots, in the order given. Left bubbles are `them`, right bubbles are `me`. */
  readScreenshots(images: ImageInput[], options: CallOptions): Promise<ReadResult>;

  /** Write the reply in the partner language. Returns the reply text only. */
  writeReply(english: string, options: ReplyOptions): Promise<string>;

  /** Two other phrasings of the same reply, different from `current`. */
  replyAlternatives(english: string, current: string, options: ReplyOptions): Promise<string[]>;

  /**
   * Translate partner-language text back to English.
   * The request must contain the partner-language text and nothing derived from the English input,
   * so the result is an independent check on what would be sent.
   */
  backTranslate(partnerText: string, options: CallOptions): Promise<string>;

  /** Romanised reading of partner-language text. Resolves to '' when the language has no reading. */
  reading(partnerText: string, options: CallOptions): Promise<string>;

  /** Word-by-word gloss of one message. */
  explain(partnerText: string, options: CallOptions): Promise<GlossItem[]>;

  /**
   * Standard engine: one utterance as 16 kHz mono WAV bytes.
   * `direction` other than `auto` tells the model which language to expect.
   */
  translateUtterance(
    wav: Uint8Array,
    options: CallOptions & { direction: Direction; withReading?: boolean },
  ): Promise<UtteranceTranslation>;
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------

/**
 * Microphone capture: getUserMedia, AudioWorklet, resampling to 16 kHz.
 * One instance lives for the whole app and is started and stopped many times.
 */
export interface MicSource {
  /**
   * Ask for the microphone and start capturing. The first call must come from a tap.
   * Rejects with `MicError`. Safe to call again after `stop()`, including outside a tap:
   * the instance keeps its AudioContext between runs so a restart needs no new gesture.
   */
  start(): Promise<void>;
  /** Stop capturing and release the microphone (the recording indicator goes away). */
  stop(): void;
  readonly running: boolean;
  /** 16 kHz mono PCM16 frames of 1600 samples (100 ms). */
  onFrame(listener: (frame: Int16Array) => void): Unsubscribe;
  /** Called when capture dies after it had started (device lost, interruption). */
  onError(listener: (error: MicError) => void): Unsubscribe;
}

/**
 * Plays 24 kHz mono PCM16 chunks back to back.
 * One instance lives for the whole app; engines call `flush()` when they stop, never `close()`.
 */
export interface PcmPlayer {
  /** Create or resume the AudioContext. Must be called from a tap. Safe to call repeatedly. */
  unlock(): Promise<void>;
  enqueue(chunk: Int16Array): void;
  /** Drop everything queued and stop the current sound. */
  flush(): void;
  /** True from the first queued sample until the last one has been played. */
  readonly playing: boolean;
  onPlayingChange(listener: (playing: boolean) => void): Unsubscribe;
  close(): void;
}

/** Browser speech synthesis, for the Standard engine. One instance lives for the whole app. */
export interface SpeechOutput {
  /** Prime speechSynthesis. Must be called from a tap. Safe to call repeatedly. */
  unlock(): void;
  /** True when a voice exists for this locale. Voices load asynchronously, so this can change. */
  hasVoice(locale: string): boolean;
  /**
   * Resolves when the utterance has finished, was cancelled, or could not be spoken. Never rejects.
   * A call while speaking replaces the current utterance.
   */
  speak(text: string, locale: string): Promise<void>;
  cancel(): void;
  readonly speaking: boolean;
  onSpeakingChange(listener: (speaking: boolean) => void): Unsubscribe;
}

/**
 * Half-duplex gate. Anything that makes sound reports it here; anything that
 * sends microphone audio anywhere checks `blocked` first and sends nothing while it is true.
 * `blocked` stays true for a short tail after the last sound ends.
 */
export interface HalfDuplexGate {
  /** `source` names the sound producer (`pcm`, `speech`) so several can overlap. */
  setPlaying(source: string, playing: boolean): void;
  readonly blocked: boolean;
  onChange(listener: (blocked: boolean) => void): Unsubscribe;
  /** Clear all sources and the tail, for stop and teardown. */
  reset(): void;
}

/** Splits a stream of 16 kHz frames into utterances. */
export interface VadSegmenter {
  push(frame: Int16Array): void;
  /** Manual "end turn": emit what has been collected so far, if it holds speech. */
  endTurn(): void;
  /** Drop any partial utterance. */
  reset(): void;
  /** One complete utterance as 16 kHz mono PCM16, trimmed with a little padding. */
  onUtterance(listener: (pcm: Int16Array) => void): Unsubscribe;
  onSpeakingChange(listener: (speaking: boolean) => void): Unsubscribe;
}

export interface WakeLock {
  /** Keep the screen on where the API exists. Never throws. */
  acquire(): Promise<void>;
  release(): void;
}

// ---------------------------------------------------------------------------
// Conversation
// ---------------------------------------------------------------------------

export type ConversationMode = 'two-way' | 'listen';

/**
 * `auto`: detect who is speaking.
 * `to-partner`: everything heard is the home language and goes to the partner language.
 * `to-home`: everything heard is the partner language and goes to the home language.
 * Listen mode always behaves as `to-home`.
 */
export type Direction = 'auto' | 'to-partner' | 'to-home';

export interface ConversationRow {
  id: string;
  /** Epoch milliseconds when the row began. */
  at: number;
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  /** What was said. Grows while a Live row is streaming. */
  original: string;
  /** The translation. Grows while a Live row is streaming. */
  translation: string;
  /** Romanised reading of the partner-language side. Filled in later by a separate call. */
  reading?: string;
  /** False while the row may still change. */
  final: boolean;
}

export type EngineKind = 'live' | 'standard';

export type EngineStatus =
  | 'idle'
  | 'starting' // asking for the microphone, opening sessions
  | 'listening'
  | 'translating' // Standard engine: an utterance is with the model
  | 'speaking' // translated audio is playing and the microphone is gated
  | 'reconnecting'
  | 'stopped';

export type EngineErrorKind =
  | 'mic' // see `micError`
  | 'gemini' // see `geminiError`
  | 'live-unavailable' // the Live engine cannot run: the controller falls back to Standard
  | 'unknown';

export interface EngineError {
  kind: EngineErrorKind;
  /** Plain words for the user. */
  message: string;
  micError?: MicErrorKind;
  geminiError?: GeminiErrorKind;
  /** The exact technical error, for the report and the console. Never contains the key. */
  detail?: string;
}

export type EngineEvent =
  | { type: 'status'; status: EngineStatus }
  /** Insert or update the row with this id. */
  | { type: 'row'; row: ConversationRow }
  /** The engine has stopped because of this error. */
  | { type: 'error'; error: EngineError }
  /** Something the user should know that did not stop the engine (one utterance failed, a reconnect happened). */
  | { type: 'notice'; message: string };

export interface EngineStartOptions {
  mode: ConversationMode;
  direction: Direction;
  home: LanguageConfig;
  partner: LanguageConfig;
  speechOutput: boolean;
}

/** One running conversation. Created per start, thrown away after stop. */
export interface ConversationEngine {
  readonly kind: EngineKind;
  /**
   * Must be called from a tap. Before its first `await`, every engine calls
   * `deps.player.unlock()`, `deps.speech.unlock()` and `deps.mic.start()`, whether or not
   * it uses all three, so that a fallback engine started later needs no new tap.
   * Resolves once listening. Never rejects: failures arrive as an `error` event,
   * and the promise then resolves.
   */
  start(options: EngineStartOptions): Promise<void>;
  /**
   * Stops capture, playback and sessions. Marks open rows final. Idempotent.
   * Before its first `await` it calls `deps.mic.stop()` and `deps.player.flush()`:
   * the audio parts are shared, so a stop that released the microphone late could
   * cut off the next engine, which may be started in the very next tap.
   */
  stop(): Promise<void>;
  setDirection(direction: Direction): void;
  setSpeechOutput(on: boolean): void;
  /** Manual "end turn". The Live engine may ignore it. */
  endTurn(): void;
  onEvent(listener: (event: EngineEvent) => void): Unsubscribe;
}

/**
 * What an engine is built from. Tests pass fakes.
 * `mic`, `player`, `speech` and `wakeLock` are shared by every engine the app creates;
 * `gate` is new for each engine. An engine reports all sound it makes to the gate
 * (`player.onPlayingChange`, `speech.onSpeakingChange`) and drops microphone frames while `gate.blocked`.
 */
export interface EngineDeps {
  mic: MicSource;
  player: PcmPlayer;
  speech: SpeechOutput;
  gate: HalfDuplexGate;
  wakeLock: WakeLock;
  gemini: GeminiService;
  /** The key, for the Live WebSocket. */
  apiKey: string;
  models: ModelConfig;
}

export type EngineFactory = (deps: EngineDeps) => ConversationEngine;

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export type HistoryEntry =
  | { type: 'row'; row: ConversationRow }
  | { type: 'read'; input: 'text' | 'screenshots'; result: ReadResult }
  | {
      type: 'reply';
      english: string;
      reply: string;
      register: Register;
      backTranslation?: string;
      reading?: string;
    };

export interface HistorySession {
  id: string;
  kind: 'conversation' | 'text';
  /** Epoch milliseconds. */
  startedAt: number;
  updatedAt: number;
  partnerLanguage: LanguageCode;
  /** Short label for the list: first words of the first entry. */
  title: string;
  /** For conversations: which mode and engine produced it. */
  mode?: ConversationMode;
  engine?: EngineKind;
  entries: HistoryEntry[];
}

export type HistorySummary = Omit<HistorySession, 'entries'> & { entryCount: number };

/** Sessions saved on this device in IndexedDB. */
export interface HistoryStore {
  /** False when IndexedDB could not be used and sessions live in memory only. Absent means true. */
  readonly persistent?: boolean;
  /** Newest first. */
  list(): Promise<HistorySummary[]>;
  get(id: string): Promise<HistorySession | undefined>;
  /** Insert or replace. */
  put(session: HistorySession): Promise<void>;
  delete(id: string): Promise<void>;
  clear(): Promise<void>;
  subscribe(listener: () => void): Unsubscribe;
}

// ---------------------------------------------------------------------------
// The service container handed to every screen
// ---------------------------------------------------------------------------

export interface AppServices {
  settings: SettingsStore;
  keyStore: KeyStore;
  history: HistoryStore;
  models: ModelConfig;
  home: LanguageConfig;
  /** Every partner language the app is configured for. */
  partners: LanguageConfig[];
  /** The partner language chosen in settings. */
  partner(): LanguageConfig;
  /** A service bound to the current key. Throws `GeminiError('no-key')` when no key is stored. */
  gemini(): GeminiService;
  /**
   * A new engine for one conversation, built on the app's shared audio parts.
   * Synchronous, so it can run inside a tap handler. Throws `GeminiError('no-key')` when no key is stored.
   */
  createEngine(kind: EngineKind): ConversationEngine;
  /** True in demo mode (`?demo=1`): canned data, no network, no microphone. */
  demo: boolean;
}
