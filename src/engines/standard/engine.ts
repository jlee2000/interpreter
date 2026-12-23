import type {
  ConversationEngine,
  ConversationRow,
  Direction,
  EngineDeps,
  EngineError,
  EngineEvent,
  EngineStartOptions,
  EngineStatus,
  GeminiErrorKind,
  LanguageCode,
  LanguageConfig,
  Unsubscribe,
  UtteranceTranslation,
  VadSegmenter,
} from '../../contracts';
import { GeminiError } from '../../contracts';
import { createVadSegmenter, encodeWav, toMicError, type VadOptions } from '../../audio';
import { GEMINI_ERROR_TEXT, MIC_ERROR_TEXT } from '../../core/messages';

/**
 * Standard engine: microphone frames → voice activity detection → one utterance at a time as
 * a 16 kHz WAV → `GeminiService.translateUtterance` (one structured call) → one final row →
 * browser speech synthesis of the translation.
 *
 * Every dependency is injected (EngineDeps), so the engine runs in Node with fakes.
 *
 * Half-duplex (two-way mode): the engine reports its own speech (`speech.onSpeakingChange`)
 * and any PCM playback (`player.onPlayingChange`) to the gate. While `gate.blocked`, every
 * microphone frame is dropped before the VAD sees it, and a partial utterance is discarded,
 * so sound the app makes is never transcribed. In Listen mode the engine does not report its
 * speech to the gate (D-008): Listen only ever produces partner-to-home rows and speaks the
 * home language, so its own speech cannot loop, and gating would cut holes in the captions.
 *
 * Each utterance has its own 20 s deadline: a request that stalls is skipped with a notice and
 * the next utterance goes ahead. When a translation is about to be spoken and the device has no
 * voice for its language, one notice per run and language says so.
 *
 * Runs: `start()` begins a run and `stop()` ends it; an `error` event also ends it. A run
 * that has ended emits nothing more. `stop()` and the error path release the shared
 * microphone and flush the shared player synchronously, so the next engine, started in the
 * very next tap, is never cut off by this one.
 */

export interface StandardEngineOptions {
  /** VAD tuning; defaults are in src/audio/vad.ts. */
  vad?: VadOptions;
  /** Replace the VAD (tests). */
  createVad?: (options?: VadOptions) => VadSegmenter;
  /** Epoch milliseconds. Default `Date.now`. */
  now?: () => number;
  /** Row ids. Default random. */
  newId?: () => string;
  /**
   * The longest one utterance may stay with the model before it is skipped (A-02).
   * Default 20000 ms: a warm call takes 1 to 2 s, a cold one up to about 10 s.
   */
  utteranceTimeoutMs?: number;
}

const UTTERANCE_RATE = 16000;
export const UTTERANCE_TIMEOUT_MS = 20_000;
export const TIMEOUT_NOTICE = 'That one took too long and was skipped.';

/** One call failed; the engine keeps listening. */
const TRANSIENT: ReadonlySet<GeminiErrorKind> = new Set(['network', 'rate-limit', 'bad-response', 'blocked', 'unknown']);
/** Retrying will not help: the run ends with an error event. */
const FATAL: ReadonlySet<GeminiErrorKind> = new Set(['bad-key', 'quota', 'no-key', 'model-unavailable', 'offline']);

interface Pending {
  pcm: Int16Array;
  direction: Direction;
  /** Epoch ms when the utterance began. */
  at: number;
}

interface Run {
  options: EngineStartOptions;
  direction: Direction;
  speechOutput: boolean;
  /** False once the run has stopped or failed: nothing is emitted after that. */
  active: boolean;
  micReady: boolean;
  status: EngineStatus | null;
  vad: VadSegmenter;
  unsubscribes: Unsubscribe[];
  queue: Pending[];
  pumping: boolean;
  inFlight: AbortController | null;
  /** Two-way: the engine is waiting for the speech of a translation to finish. */
  awaitingSpeech: boolean;
  /** Two-way: that speech is audibly playing (from `speech.onSpeakingChange`). */
  speakingOwn: boolean;
  /** Listen: speech is chained so captions never wait for it. */
  speechChain: Promise<void>;
  discarding: boolean;
  /** Languages already told "no voice" in this run (A-06). */
  noVoiceNoticed: Set<string>;
  started: Promise<void>;
}

const primaryTag = (code: string) => code.trim().toLowerCase().split(/[-_]/)[0] ?? '';

function defaultId(): string {
  const cryptoApi = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (cryptoApi?.randomUUID) return `std-${cryptoApi.randomUUID()}`;
  return `std-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const safely = (action: () => void) => {
  try {
    action();
  } catch (error) {
    console.warn('Standard engine:', error instanceof Error ? error.name : 'unknown error');
  }
};

export function createStandardEngine(deps: EngineDeps, engineOptions: StandardEngineOptions = {}): ConversationEngine {
  const listeners = new Set<(event: EngineEvent) => void>();
  const makeVad = engineOptions.createVad ?? createVadSegmenter;
  const now = engineOptions.now ?? (() => Date.now());
  const newId = engineOptions.newId ?? defaultId;
  const utteranceTimeoutMs = engineOptions.utteranceTimeoutMs ?? UTTERANCE_TIMEOUT_MS;
  let run: Run | null = null;

  const emit = (r: Run, event: EngineEvent) => {
    if (!r.active) return;
    for (const listener of [...listeners]) {
      try {
        listener(event);
      } catch (error) {
        console.error('Engine listener failed:', error);
      }
    }
  };

  const setStatus = (r: Run, status: EngineStatus) => {
    if (!r.active || r.status === status) return;
    r.status = status;
    emit(r, { type: 'status', status });
  };

  const refreshStatus = (r: Run) => {
    if (!r.active) return;
    if (!r.micReady) setStatus(r, 'starting');
    else if (r.speakingOwn) setStatus(r, 'speaking');
    else if (r.inFlight || r.awaitingSpeech) setStatus(r, 'translating');
    else setStatus(r, 'listening');
  };

  /** Release everything this run holds. Synchronous: the audio parts are shared. */
  const teardown = (r: Run) => {
    for (const unsubscribe of r.unsubscribes.splice(0)) safely(unsubscribe);
    safely(() => deps.mic.stop());
    safely(() => deps.player.flush());
    safely(() => deps.speech.cancel());
    r.inFlight?.abort();
    r.inFlight = null;
    r.queue = [];
    safely(() => deps.gate.reset());
    safely(() => deps.wakeLock.release());
    safely(() => r.vad.reset());
  };

  /** End the run with an error event; nothing follows it. */
  const fail = (r: Run, error: EngineError) => {
    if (!r.active) return;
    teardown(r);
    emit(r, { type: 'error', error });
    r.active = false;
  };

  const micFailure = (r: Run, cause: unknown) => {
    const micError = toMicError(cause);
    fail(r, { kind: 'mic', micError: micError.kind, message: MIC_ERROR_TEXT[micError.kind], detail: micError.message });
  };

  const languages = (r: Run, code: LanguageCode | 'other'): { source: LanguageConfig; target: LanguageConfig } | null => {
    const { home, partner } = r.options;
    const tag = primaryTag(code);
    if (tag === primaryTag(home.code)) return { source: home, target: partner };
    if (tag === primaryTag(partner.code)) return { source: partner, target: home };
    return null;
  };

  const toRow = (r: Run, result: UtteranceTranslation, item: Pending): ConversationRow | null => {
    if (!result.isSpeech) return null;
    const pair = languages(r, result.detectedLanguage);
    if (!pair) {
      emit(r, {
        type: 'notice',
        message: `That sounded like a language other than ${r.options.home.name} or ${r.options.partner.name}, so it was not translated.`,
      });
      return null;
    }
    // Listen mode and the forced to-home direction only ever translate the partner language.
    if ((r.options.mode === 'listen' || item.direction === 'to-home') && pair.source !== r.options.partner) return null;
    const original = (result.transcript ?? '').trim();
    if (!original) return null;
    return {
      id: newId(),
      at: item.at,
      sourceLanguage: pair.source.code,
      targetLanguage: pair.target.code,
      original,
      translation: (result.translation ?? '').trim(),
      final: true,
    };
  };

  const callFailed = (r: Run, error: unknown) => {
    if (error instanceof GeminiError) {
      if (error.kind === 'aborted') return;
      if (FATAL.has(error.kind)) {
        fail(r, { kind: 'gemini', geminiError: error.kind, message: GEMINI_ERROR_TEXT[error.kind], detail: error.message });
        return;
      }
      if (TRANSIENT.has(error.kind)) {
        emit(r, { type: 'notice', message: `That phrase was not translated. ${GEMINI_ERROR_TEXT[error.kind]}` });
        return;
      }
    }
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.warn('Utterance translation failed:', detail.slice(0, 200));
    emit(r, { type: 'notice', message: `That phrase was not translated. ${GEMINI_ERROR_TEXT.unknown}` });
  };

  const speakFor = (r: Run, row: ConversationRow): Promise<void> => {
    const target = primaryTag(row.targetLanguage) === primaryTag(r.options.home.code) ? r.options.home : r.options.partner;
    // A-06: asked only now, when a translation is ready to be spoken, because voices load
    // asynchronously. Once per run and language.
    if (!deps.speech.hasVoice(target.speechLocale) && !r.noVoiceNoticed.has(target.code)) {
      r.noVoiceNoticed.add(target.code);
      emit(r, {
        type: 'notice',
        message: `No ${target.name} voice is installed on this device, so translations are shown but not spoken.`,
      });
    }
    return deps.speech.speak(row.translation, target.speechLocale).catch(() => undefined);
  };

  type Outcome =
    | { kind: 'result'; result: UtteranceTranslation }
    | { kind: 'error'; error: unknown }
    | { kind: 'timeout' }
    | { kind: 'aborted' };

  /**
   * One call with its own deadline (A-02). The deadline does not depend on the service
   * honouring the abort signal: a request that never answers is skipped all the same.
   */
  const ask = (wav: Uint8Array, item: Pending, r: Run, controller: AbortController): Promise<Outcome> =>
    new Promise<Outcome>((resolve) => {
      let settled = false;
      const done = (outcome: Outcome) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        controller.signal.removeEventListener('abort', onAbort);
        resolve(outcome);
      };
      const onAbort = () => done({ kind: 'aborted' });
      const timer = setTimeout(() => {
        done({ kind: 'timeout' });
        controller.abort();
      }, utteranceTimeoutMs);
      controller.signal.addEventListener('abort', onAbort);
      let call: Promise<UtteranceTranslation>;
      try {
        call = deps.gemini.translateUtterance(wav, {
          partner: r.options.partner,
          direction: item.direction,
          withReading: false,
          signal: controller.signal,
        });
      } catch (error) {
        call = Promise.reject(error);
      }
      call.then(
        (result) => done({ kind: 'result', result }),
        (error: unknown) => done({ kind: 'error', error }),
      );
    });

  const handle = async (r: Run, item: Pending): Promise<void> => {
    const controller = new AbortController();
    r.inFlight = controller;
    refreshStatus(r);
    const outcome = await ask(encodeWav(item.pcm, UTTERANCE_RATE), item, r, controller);
    if (r.inFlight === controller) r.inFlight = null;
    if (!r.active || outcome.kind === 'aborted') return;
    if (outcome.kind === 'timeout') {
      emit(r, { type: 'notice', message: TIMEOUT_NOTICE });
      return;
    }
    if (outcome.kind === 'error') {
      callFailed(r, outcome.error);
      return;
    }
    const row = toRow(r, outcome.result, item);
    if (!row) return;
    emit(r, { type: 'row', row });
    if (!r.speechOutput || !row.translation) return;
    if (r.options.mode === 'listen') {
      r.speechChain = r.speechChain.then(() => (r.active && r.speechOutput ? speakFor(r, row) : undefined));
      return;
    }
    // Status stays `translating` until the speech is heard, then `speaking` (see onSpeakingChange).
    r.awaitingSpeech = true;
    await speakFor(r, row);
    r.awaitingSpeech = false;
    r.speakingOwn = false;
  };

  const pump = async (r: Run): Promise<void> => {
    if (r.pumping) return;
    r.pumping = true;
    try {
      while (r.active && r.queue.length > 0) {
        const item = r.queue.shift();
        if (item) await handle(r, item);
      }
    } finally {
      r.pumping = false;
    }
    refreshStatus(r);
  };

  const effectiveDirection = (r: Run): Direction => (r.options.mode === 'listen' ? 'to-home' : r.direction);

  const onFrame = (r: Run, frame: Int16Array) => {
    if (!r.active) return;
    if (deps.gate.blocked) {
      // The app is making sound (or just stopped): drop the frame and anything collected.
      if (!r.discarding) {
        r.discarding = true;
        r.vad.reset();
      }
      return;
    }
    r.discarding = false;
    r.vad.push(frame);
  };

  return {
    kind: 'standard',

    start(options) {
      if (run?.active) return run.started;
      const r: Run = {
        options: { ...options },
        direction: options.direction,
        speechOutput: options.speechOutput,
        active: true,
        micReady: false,
        status: null,
        vad: makeVad(engineOptions.vad),
        unsubscribes: [],
        queue: [],
        pumping: false,
        inFlight: null,
        awaitingSpeech: false,
        speakingOwn: false,
        speechChain: Promise.resolve(),
        discarding: false,
        noVoiceNoticed: new Set(),
        started: Promise.resolve(),
      };
      run = r;

      r.unsubscribes.push(
        deps.mic.onFrame((frame) => onFrame(r, frame)),
        deps.mic.onError((error) => micFailure(r, error)),
        deps.gate.onChange((blocked) => {
          if (blocked && r.active) {
            r.discarding = true;
            r.vad.reset();
          }
        }),
        r.vad.onUtterance((pcm) => {
          if (!r.active) return;
          r.queue.push({ pcm, direction: effectiveDirection(r), at: now() - Math.round((pcm.length / UTTERANCE_RATE) * 1000) });
          void pump(r);
        }),
      );
      if (options.mode === 'two-way') {
        r.unsubscribes.push(
          deps.speech.onSpeakingChange((speaking) => {
            deps.gate.setPlaying('speech', speaking);
            if (!r.awaitingSpeech) return;
            if (speaking) {
              r.speakingOwn = true;
            } else {
              // The speech this run waited for is over.
              r.speakingOwn = false;
              r.awaitingSpeech = false;
            }
            refreshStatus(r);
          }),
          deps.player.onPlayingChange((playing) => deps.gate.setPlaying('pcm', playing)),
        );
        if (deps.speech.speaking) deps.gate.setPlaying('speech', true);
        if (deps.player.playing) deps.gate.setPlaying('pcm', true);
      }

      // Inside the tap, before any await: unlock output, ask for the microphone, keep the screen on.
      safely(() => void deps.player.unlock().catch(() => undefined));
      safely(() => deps.speech.unlock());
      let micStarted: Promise<void>;
      try {
        micStarted = deps.mic.start();
      } catch (error) {
        micStarted = Promise.reject(error);
      }
      safely(() => void deps.wakeLock.acquire().catch(() => undefined));
      refreshStatus(r);

      r.started = (async () => {
        try {
          await micStarted;
        } catch (error) {
          if (r.active) micFailure(r, error);
          return;
        }
        if (!r.active) return;
        r.micReady = true;
        refreshStatus(r);
      })();
      return r.started;
    },

    stop() {
      const r = run;
      if (!r?.active) return Promise.resolve();
      // Synchronous: the microphone is released and the player flushed before this returns.
      teardown(r);
      setStatus(r, 'stopped');
      r.active = false;
      return Promise.resolve();
    },

    setDirection(direction) {
      if (run?.active) run.direction = direction;
    },

    setSpeechOutput(on) {
      const r = run;
      if (!r?.active) return;
      r.speechOutput = on;
      if (!on) safely(() => deps.speech.cancel());
    },

    endTurn() {
      const r = run;
      if (!r?.active || deps.gate.blocked) return;
      r.vad.endTurn();
    },

    onEvent(listener) {
      const entry = (event: EngineEvent) => listener(event);
      listeners.add(entry);
      return () => {
        listeners.delete(entry);
      };
    },
  };
}
