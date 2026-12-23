// Fakes for the Standard engine's dependencies. Every fake writes what it is asked to do into
// a shared `log`, so tests can check the order of calls (for example, what happens before
// the first await of start() and stop()).
import type {
  EngineDeps,
  EngineEvent,
  GeminiService,
  MicSource,
  PcmPlayer,
  SpeechOutput,
  UtteranceTranslation,
  WakeLock,
} from '../../../src/contracts';
import { MicError } from '../../../src/contracts';
import { HOME_LANGUAGE, partnerByCode } from '../../../src/config/languages';
import { createHalfDuplexGate } from '../../../src/audio';
import type { EngineStartOptions, HalfDuplexGate } from '../../../src/contracts';

export const HOME = HOME_LANGUAGE;
export const PARTNER = partnerByCode('ja');

export function startOptions(overrides: Partial<EngineStartOptions> = {}): EngineStartOptions {
  return { mode: 'two-way', direction: 'auto', home: HOME, partner: PARTNER, speechOutput: true, ...overrides };
}

type Listener<T> = (value: T) => void;

function listeners<T>() {
  const set = new Set<Listener<T>>();
  return {
    on(listener: Listener<T>) {
      const entry: Listener<T> = (value) => listener(value);
      set.add(entry);
      return () => {
        set.delete(entry);
      };
    },
    emit(value: T) {
      for (const listener of [...set]) listener(value);
    },
    get size() {
      return set.size;
    },
  };
}

export class FakeMic implements MicSource {
  running = false;
  starts = 0;
  stops = 0;
  /** What the next start() does. */
  next: 'resolve' | 'pending' | { reject: unknown } = 'resolve';
  private pending: { resolve: () => void; reject: (e: unknown) => void } | null = null;
  private frames = listeners<Int16Array>();
  private errors = listeners<MicError>();
  constructor(private readonly log: string[] = []) {}

  start(): Promise<void> {
    this.log.push('mic.start');
    this.starts++;
    const mode = this.next;
    if (mode === 'resolve') {
      this.running = true;
      return Promise.resolve();
    }
    if (mode === 'pending') {
      return new Promise((resolve, reject) => {
        this.pending = {
          resolve: () => {
            this.running = true;
            resolve();
          },
          reject,
        };
      });
    }
    return Promise.reject(mode.reject);
  }
  /** Settle a pending start. */
  grant() {
    this.pending?.resolve();
    this.pending = null;
  }
  stop() {
    this.log.push('mic.stop');
    this.stops++;
    this.running = false;
  }
  onFrame(listener: Listener<Int16Array>) {
    return this.frames.on(listener);
  }
  onError(listener: Listener<MicError>) {
    return this.errors.on(listener);
  }
  /** The microphone delivers a frame (it does, whether or not anyone listens). */
  push(frame: Int16Array) {
    this.frames.emit(frame);
  }
  fail(error: MicError) {
    this.running = false;
    this.errors.emit(error);
  }
  get listenerCount() {
    return this.frames.size;
  }
}

export class FakePlayer implements PcmPlayer {
  playing = false;
  unlocks = 0;
  flushes = 0;
  private changes = listeners<boolean>();
  constructor(private readonly log: string[] = []) {}
  unlock() {
    this.log.push('player.unlock');
    this.unlocks++;
    return Promise.resolve();
  }
  enqueue() {
    this.setPlaying(true);
  }
  flush() {
    this.log.push('player.flush');
    this.flushes++;
    this.setPlaying(false);
  }
  setPlaying(on: boolean) {
    if (on === this.playing) return;
    this.playing = on;
    this.changes.emit(on);
  }
  onPlayingChange(listener: Listener<boolean>) {
    return this.changes.on(listener);
  }
  close() {
    this.flush();
  }
}

export interface SpokenRecord {
  text: string;
  locale: string;
  /** Time (Date.now under fake timers) when it began and ended. */
  startedAt: number;
  endedAt: number | null;
  cancelled: boolean;
}

/**
 * Speech output that "plays" for `durationMs(text)` on the (fake) clock.
 * `onPlay` runs while each utterance plays, so a test can feed the sound back into a microphone.
 */
export class FakeSpeech implements SpeechOutput {
  speaking = false;
  unlocks = 0;
  cancels = 0;
  spoken: SpokenRecord[] = [];
  voices = new Set(['en-US', 'ja-JP']);
  durationMs: (text: string) => number = (text) => 400 + 60 * Array.from(text).length;
  /** When false, speak() resolves at once without ever reporting `speaking`. */
  audible = true;
  private changes = listeners<boolean>();
  private current: { record: SpokenRecord; done: () => void; timer: ReturnType<typeof setTimeout> } | null = null;
  constructor(private readonly log: string[] = []) {}

  unlock() {
    this.log.push('speech.unlock');
    this.unlocks++;
  }
  hasVoice(locale: string) {
    return this.voices.has(locale);
  }
  speak(text: string, locale: string): Promise<void> {
    this.log.push(`speech.speak:${locale}`);
    const record: SpokenRecord = { text, locale, startedAt: Date.now(), endedAt: null, cancelled: false };
    this.spoken.push(record);
    if (!this.audible) {
      record.endedAt = record.startedAt;
      return Promise.resolve();
    }
    this.finishCurrent(true);
    return new Promise((resolve) => {
      const done = () => {
        record.endedAt = Date.now();
        this.current = null;
        this.setSpeaking(false);
        resolve();
      };
      const timer = setTimeout(done, this.durationMs(text));
      this.current = { record, done, timer };
      this.setSpeaking(true);
    });
  }
  cancel() {
    this.log.push('speech.cancel');
    this.cancels++;
    this.finishCurrent(true);
  }
  private finishCurrent(cancelled: boolean) {
    const current = this.current;
    if (!current) return;
    clearTimeout(current.timer);
    current.record.cancelled = cancelled;
    current.done();
  }
  private setSpeaking(on: boolean) {
    if (on === this.speaking) return;
    this.speaking = on;
    this.changes.emit(on);
  }
  onSpeakingChange(listener: Listener<boolean>) {
    return this.changes.on(listener);
  }
}

export class FakeWakeLock implements WakeLock {
  held = false;
  acquires = 0;
  releases = 0;
  constructor(private readonly log: string[] = []) {}
  acquire() {
    this.log.push('wakeLock.acquire');
    this.acquires++;
    this.held = true;
    return Promise.resolve();
  }
  release() {
    this.log.push('wakeLock.release');
    this.releases++;
    this.held = false;
  }
}

export interface UtteranceCall {
  wav: Uint8Array;
  options: Parameters<GeminiService['translateUtterance']>[1];
}

type Responder = (call: UtteranceCall, index: number) => UtteranceTranslation | Promise<UtteranceTranslation>;

/** A GeminiService whose translateUtterance answers with `respond`; everything else throws. */
export class FakeGemini implements GeminiService {
  calls: UtteranceCall[] = [];
  respond: Responder = () => ({ isSpeech: true, detectedLanguage: 'en', transcript: 'Hello', translation: 'こんにちは' });
  private notUsed = () => Promise.reject(new Error('not used by the Standard engine'));
  testKey = this.notUsed;
  readText = this.notUsed;
  readScreenshots = this.notUsed;
  writeReply = this.notUsed;
  replyAlternatives = this.notUsed;
  backTranslate = this.notUsed;
  reading = this.notUsed;
  explain = this.notUsed;
  translateUtterance(wav: Uint8Array, options: UtteranceCall['options']): Promise<UtteranceTranslation> {
    const call = { wav, options };
    const index = this.calls.push(call) - 1;
    try {
      return Promise.resolve(this.respond(call, index));
    } catch (error) {
      return Promise.reject(error);
    }
  }
}

/** A promise with its resolve and reject exposed. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

export interface Harness {
  log: string[];
  mic: FakeMic;
  player: FakePlayer;
  speech: FakeSpeech;
  wakeLock: FakeWakeLock;
  gemini: FakeGemini;
  gate: HalfDuplexGate;
  deps: EngineDeps;
  events: EngineEvent[];
}

export function harness(options: { gate?: HalfDuplexGate } = {}): Harness {
  const log: string[] = [];
  const mic = new FakeMic(log);
  const player = new FakePlayer(log);
  const speech = new FakeSpeech(log);
  const wakeLock = new FakeWakeLock(log);
  const gemini = new FakeGemini();
  const gate = options.gate ?? createHalfDuplexGate();
  const deps: EngineDeps = {
    mic,
    player,
    speech,
    gate,
    wakeLock,
    gemini,
    apiKey: 'fake-key-for-tests',
    models: { apiVersion: 'v1beta', liveTranslate: 'x', text: 'x', vision: 'x', audio: 'x', judge: 'x', thinking: {} },
  };
  return { log, mic, player, speech, wakeLock, gemini, gate, deps, events: [] };
}
