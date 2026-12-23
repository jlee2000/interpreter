import type { SpeechOutput } from '../contracts';
import { createEmitter } from './emitter';

/**
 * Browser speech synthesis for the Standard engine.
 *
 * iPhone Safari rules and quirks handled here:
 * - The first utterance must start inside a tap: `unlock()` speaks a silent one.
 * - Voices load asynchronously (`voiceschanged`; Safari sometimes never fires it, so the
 *   list is also re-read on every call). A voice is picked for the locale: exact
 *   language-region first, then the language alone, preferring local voices. When the voice
 *   list is loaded and has no voice for the language, `speak()` resolves at once rather than
 *   read the text with a voice for another language.
 * - `end` is sometimes never fired, and a cancelled or stuck queue can swallow the next
 *   utterance. Every `speak()` has three guards: a start timeout, a poll that notices the
 *   engine went quiet without an `end`, and a watchdog scaled to the text length. Whatever
 *   happens, the promise resolves and `speaking` goes back to false: the half-duplex gate
 *   depends on it. `speaking` goes false only after a real `end`/`error` event or after
 *   cancelling the engine, never on a guess alone, so the gate cannot open while the app is
 *   still audible. A queue found busy with something that is not ours is cancelled first,
 *   and the new utterance starts a moment after the cancel.
 * - Utterance objects are kept referenced until they finish, so their events are not lost
 *   to garbage collection.
 *
 * `speak()` never rejects. A new `speak()` while one is playing replaces it.
 */

export interface SpeechGuards {
  /** Watchdog: base allowance. Default 4000 ms. */
  baseMs: number;
  /** Watchdog: extra allowance per character. Default 180 ms (Japanese runs about 8 characters a second). */
  perCharMs: number;
  /** An utterance that has not started by then, and is not queued, is given up. Default 4000 ms. */
  startTimeoutMs: number;
  /** How often the engine's own `speaking` flag is checked for a missing `end`. Default 250 ms. */
  pollMs: number;
  /** Polls in a row that must see a quiet engine. Default 3. */
  quietPolls: number;
  /** Delay between a cancel and the next utterance (Safari can drop one spoken at once). Default 120 ms. */
  afterCancelMs: number;
}

export const SPEECH_GUARDS: SpeechGuards = {
  baseMs: 4000,
  perCharMs: 180,
  startTimeoutMs: 4000,
  pollMs: 250,
  quietPolls: 3,
  afterCancelMs: 120,
};

export interface SpeechOutputOptions {
  /** Default `globalThis.speechSynthesis`. Null means no speech synthesis. */
  synth?: SpeechSynthesis | null;
  /** Default `new SpeechSynthesisUtterance(text)`. */
  createUtterance?: (text: string) => SpeechSynthesisUtterance;
  guards?: Partial<SpeechGuards>;
}

const normaliseLocale = (locale: string) => locale.trim().replace(/_/g, '-').toLowerCase();
const primary = (locale: string) => normaliseLocale(locale).split('-')[0] ?? '';

/** Best voice for a locale: exact language-region, then language only; local voices first, then the default. */
export function pickVoice(voices: readonly SpeechSynthesisVoice[], locale: string): SpeechSynthesisVoice | null {
  const wanted = normaliseLocale(locale);
  const language = primary(locale);
  if (!language) return null;
  const rank = (voice: SpeechSynthesisVoice): number => {
    const lang = normaliseLocale(voice.lang ?? '');
    let score: number;
    if (lang === wanted) score = 0;
    else if (primary(lang) === language) score = 10;
    else return Number.POSITIVE_INFINITY;
    if (!voice.localService) score += 2;
    if (!voice.default) score += 1;
    return score;
  };
  let best: SpeechSynthesisVoice | null = null;
  let bestRank = Number.POSITIVE_INFINITY;
  for (const voice of voices) {
    const r = rank(voice);
    if (r < bestRank) {
      best = voice;
      bestRank = r;
    }
  }
  return best;
}

/** Characters, counting each code point once (a kanji counts as one). */
const characters = (text: string) => Array.from(text).length;

interface Job {
  utterance: SpeechSynthesisUtterance | null;
  resolve: () => void;
  started: boolean;
  done: boolean;
  timers: Array<ReturnType<typeof setTimeout>>;
  poll: ReturnType<typeof setInterval> | null;
}

function defaultSynth(): SpeechSynthesis | null {
  const scope = globalThis as { speechSynthesis?: SpeechSynthesis };
  return scope.speechSynthesis ?? null;
}

function defaultCreateUtterance(text: string): SpeechSynthesisUtterance {
  return new SpeechSynthesisUtterance(text);
}

export function createSpeechOutputImpl(options: SpeechOutputOptions = {}): SpeechOutput {
  const synth = options.synth === undefined ? defaultSynth() : options.synth;
  const canCreate =
    options.createUtterance !== undefined || typeof (globalThis as { SpeechSynthesisUtterance?: unknown }).SpeechSynthesisUtterance === 'function';
  const createUtterance = options.createUtterance ?? defaultCreateUtterance;
  const guards: SpeechGuards = { ...SPEECH_GUARDS, ...options.guards };
  const changes = createEmitter<boolean>();
  /** Strong references until each utterance finishes. */
  const live = new Set<SpeechSynthesisUtterance>();

  let voices: SpeechSynthesisVoice[] = [];
  let speaking = false;
  let current: Job | null = null;
  let primer: SpeechSynthesisUtterance | null = null;

  const loadVoices = () => {
    if (!synth) return;
    try {
      voices = synth.getVoices?.() ?? [];
    } catch {
      voices = [];
    }
  };

  if (synth) {
    loadVoices();
    try {
      if (typeof synth.addEventListener === 'function') synth.addEventListener('voiceschanged', loadVoices);
      else (synth as { onvoiceschanged?: unknown }).onvoiceschanged = loadVoices;
    } catch {
      // Voices are re-read on every call anyway.
    }
  }

  const voiceFor = (locale: string): SpeechSynthesisVoice | null => {
    if (voices.length === 0) loadVoices();
    return pickVoice(voices, locale);
  };

  const setSpeaking = (on: boolean) => {
    if (on === speaking) return;
    speaking = on;
    changes.emit(on);
  };

  const safeCancel = () => {
    try {
      synth?.cancel();
    } catch {
      // Nothing to cancel.
    }
  };

  /**
   * End a job. `how` is `'ended'` only for a real `end` or `error` event from the engine;
   * every other path (guards, failures, cancel) is `'cancel'` and cancels the engine before
   * `speaking` goes false, so the gate never opens while the app may still be talking.
   */
  const finish = (job: Job, how: 'ended' | 'cancel') => {
    const cancelEngine = how === 'cancel';
    if (job.done) return;
    job.done = true;
    for (const timer of job.timers) clearTimeout(timer);
    job.timers = [];
    if (job.poll !== null) clearInterval(job.poll);
    job.poll = null;
    if (job.utterance) {
      job.utterance.onstart = null;
      job.utterance.onend = null;
      job.utterance.onerror = null;
      live.delete(job.utterance);
    }
    if (current === job) {
      current = null;
      if (cancelEngine) safeCancel();
      setSpeaking(false);
    }
    job.resolve();
  };

  const busy = (): boolean => {
    try {
      return Boolean(synth?.speaking || synth?.pending);
    } catch {
      return false;
    }
  };

  const begin = (job: Job, text: string, locale: string, voice: SpeechSynthesisVoice | null) => {
    if (job.done || !synth) return;
    let utterance: SpeechSynthesisUtterance;
    try {
      utterance = createUtterance(text);
      utterance.lang = voice?.lang ?? locale;
      if (voice) utterance.voice = voice;
      utterance.rate = 1;
      utterance.pitch = 1;
      utterance.volume = 1;
    } catch {
      finish(job, 'cancel');
      return;
    }
    job.utterance = utterance;
    live.add(utterance);
    utterance.onstart = () => {
      job.started = true;
    };
    utterance.onend = () => finish(job, 'ended');
    utterance.onerror = () => finish(job, 'ended');
    try {
      if (synth.paused) synth.resume();
      synth.speak(utterance);
    } catch {
      finish(job, 'cancel');
      return;
    }
    const limit = guards.baseMs + guards.perCharMs * characters(text);
    job.timers.push(setTimeout(() => finish(job, 'cancel'), limit));
    job.timers.push(
      setTimeout(() => {
        if (!job.started && !busy()) finish(job, 'cancel');
      }, guards.startTimeoutMs),
    );
    let quiet = 0;
    job.poll = setInterval(() => {
      if (job.started && !busy()) {
        quiet++;
        // The engine says it is quiet but sent no `end`. Its flag may be wrong while sound
        // still plays (A-03), so cancel it before reporting the end: the sound and `speaking` agree.
        if (quiet >= guards.quietPolls) finish(job, 'cancel');
      } else {
        quiet = 0;
      }
    }, guards.pollMs);
  };

  return {
    unlock() {
      if (!synth || !canCreate) return;
      loadVoices();
      if (current || busy()) return;
      try {
        // A silent utterance spoken inside the tap lets later speech start outside one.
        const utterance = createUtterance(' ');
        utterance.volume = 0;
        utterance.rate = 2;
        primer = utterance;
        live.add(utterance);
        const done = () => {
          live.delete(utterance);
          if (primer === utterance) primer = null;
        };
        utterance.onend = done;
        utterance.onerror = done;
        setTimeout(done, 2000);
        synth.speak(utterance);
      } catch {
        primer = null;
      }
    },
    hasVoice(locale) {
      return voiceFor(locale) !== null;
    },
    speak(text, locale) {
      return new Promise<void>((resolve) => {
        const trimmed = text.trim();
        if (!synth || !canCreate || trimmed === '') {
          resolve();
          return;
        }
        const voice = voiceFor(locale);
        if (!voice && voices.length > 0) {
          // The list is loaded and has nothing for this language: show text only.
          resolve();
          return;
        }
        let mustWait = false;
        if (current) {
          // Replace what is playing without a false blip in `speaking` (it stays true).
          const previous = current;
          current = null;
          finish(previous, 'cancel');
          safeCancel();
          mustWait = true;
        } else if (busy() && primer === null) {
          // Something is stuck in the queue that is not ours.
          safeCancel();
          mustWait = true;
        }
        const job: Job = { utterance: null, resolve, started: false, done: false, timers: [], poll: null };
        current = job;
        setSpeaking(true);
        if (mustWait) job.timers.push(setTimeout(() => begin(job, trimmed, locale, voice), guards.afterCancelMs));
        else begin(job, trimmed, locale, voice);
      });
    },
    cancel() {
      if (current) finish(current, 'cancel');
      else if (busy() && primer === null) safeCancel();
    },
    get speaking() {
      return speaking;
    },
    onSpeakingChange(listener) {
      return changes.on(listener);
    },
  };
}
