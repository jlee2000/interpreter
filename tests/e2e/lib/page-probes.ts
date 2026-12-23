import type { Page } from '@playwright/test';

/**
 * In-page probes, installed with `context.addInitScript` before any app code runs.
 *
 * 1. A silent `speechSynthesis`. The operating system's synthesiser is not muted by
 *    `--mute-audio`, and these tests run unattended at night, so the real one must never be
 *    reached. The fake replaces both `window.speechSynthesis` and `SpeechSynthesisUtterance`
 *    (the real `utterance.voice` setter rejects anything but a real voice object), fires
 *    `start` and `end` after a short delay, and records every request.
 * 2. The microphone, in one of two modes (see mic.ts):
 *    - `page`: an in-page fake capture device. `getUserMedia({ audio })` returns a Web Audio
 *      stream that plays the test's WAV once from the moment capture opens, then silence, and
 *      starts again from the beginning for every new capture, as Chromium's own file capture
 *      does. The samples come from the Node side through a binding.
 *    - `chromium`: Chromium's own fake device plays the file; the probe only records when
 *      capture opened and stopped and leaves the stream untouched.
 *    Either way the time capture opened tells the test where in the file the page is.
 *
 * Everything is exposed on `window.__e2e`.
 */

export interface SpokenEntry {
  text: string;
  lang: string;
  voiceLang: string | null;
  /** `performance.now()` in the page. */
  requestedAt: number;
  startedAt: number | null;
  endedAt: number | null;
  /** `cancelled` when `speechSynthesis.cancel()` dropped it. */
  outcome: 'pending' | 'spoken' | 'cancelled';
}

export interface CaptureEntry {
  requestedAt: number;
  openedAt: number | null;
  error: string | null;
  audio: boolean;
  /** When the last audio track of this stream was stopped or ended. */
  stoppedAt: number | null;
}

export interface ProbeState {
  speech: SpokenEntry[];
  captures: CaptureEntry[];
}

export interface ProbeOptions {
  /** Milliseconds a fake utterance "speaks": base plus per character, capped. */
  speechBaseMs: number;
  speechPerCharMs: number;
  speechMaxMs: number;
  /** Name of the binding that returns the microphone samples, or null for Chromium's own device. */
  micBinding: string | null;
}

export const DEFAULT_PROBE_OPTIONS: ProbeOptions = {
  speechBaseMs: 150,
  speechPerCharMs: 15,
  speechMaxMs: 1200,
  micBinding: null,
};

/** What the microphone binding returns: 16-bit little-endian mono PCM, base64. */
export interface MicSamples {
  sampleRate: number;
  pcm16: string;
}

/** Runs inside the page. Must be self-contained: it is serialised by Playwright. */
export function installPageProbes(options: ProbeOptions): void {
  const w = window as unknown as Window & { __e2e?: ProbeState };
  if (w.__e2e) return;
  const state: ProbeState = { speech: [], captures: [] };
  w.__e2e = state;

  // ---------------------------------------------------------------- speech synthesis
  const VOICES = [
    { voiceURI: 'e2e-en-US', name: 'E2E English', lang: 'en-US', localService: true, default: true },
    { voiceURI: 'e2e-ja-JP', name: 'E2E Japanese', lang: 'ja-JP', localService: true, default: false },
    { voiceURI: 'e2e-ko-KR', name: 'E2E Korean', lang: 'ko-KR', localService: true, default: false },
  ];

  type Handler = ((this: unknown, event: Event) => unknown) | null;

  // Fields are `declare`d and set in constructors: this function is serialised into the page,
  // and transpiled class fields could call a helper that does not exist there.
  class FakeUtterance extends EventTarget {
    declare text: string;
    declare lang: string;
    declare voice: { lang: string; name: string } | null;
    declare volume: number;
    declare rate: number;
    declare pitch: number;
    declare onstart: Handler;
    declare onend: Handler;
    declare onerror: Handler;
    declare onpause: Handler;
    declare onresume: Handler;
    declare onmark: Handler;
    declare onboundary: Handler;
    constructor(text?: string) {
      super();
      this.text = text === undefined ? '' : String(text);
      this.lang = '';
      this.voice = null;
      this.volume = 1;
      this.rate = 1;
      this.pitch = 1;
      this.onstart = null;
      this.onend = null;
      this.onerror = null;
      this.onpause = null;
      this.onresume = null;
      this.onmark = null;
      this.onboundary = null;
    }
  }

  const fire = (target: FakeUtterance, type: 'start' | 'end' | 'error', extra: Record<string, unknown> = {}) => {
    const event = new Event(type);
    Object.defineProperty(event, 'utterance', { value: target });
    Object.defineProperty(event, 'charIndex', { value: 0 });
    Object.defineProperty(event, 'elapsedTime', { value: 0 });
    for (const [name, value] of Object.entries(extra)) Object.defineProperty(event, name, { value });
    const handler = target[`on${type}` as 'onstart' | 'onend' | 'onerror'];
    try {
      if (typeof handler === 'function') handler.call(target, event);
    } finally {
      target.dispatchEvent(event);
    }
  };

  class FakeSynthesis extends EventTarget {
    declare onvoiceschanged: Handler;
    declare queue: Array<{ utterance: FakeUtterance; entry: SpokenEntry }>;
    declare current: { utterance: FakeUtterance; entry: SpokenEntry; timer: number } | null;
    constructor() {
      super();
      this.onvoiceschanged = null;
      this.queue = [];
      this.current = null;
    }
    get speaking() {
      return this.current !== null;
    }
    get pending() {
      return this.queue.length > 0;
    }
    get paused() {
      return false;
    }
    getVoices() {
      return VOICES.map((voice) => ({ ...voice }));
    }
    speak(utterance: FakeUtterance) {
      const voice = utterance.voice as { lang?: string } | null;
      const entry: SpokenEntry = {
        text: String(utterance.text ?? ''),
        lang: String(utterance.lang ?? ''),
        voiceLang: voice && typeof voice.lang === 'string' ? voice.lang : null,
        requestedAt: performance.now(),
        startedAt: null,
        endedAt: null,
        outcome: 'pending',
      };
      state.speech.push(entry);
      this.queue.push({ utterance, entry });
      if (!this.current) this.next();
    }
    cancel() {
      const dropped = this.queue.splice(0);
      const current = this.current;
      this.current = null;
      if (current) {
        clearTimeout(current.timer);
        current.entry.outcome = 'cancelled';
        current.entry.endedAt = performance.now();
        fire(current.utterance, 'error', { error: 'interrupted' });
      }
      for (const item of dropped) {
        item.entry.outcome = 'cancelled';
        fire(item.utterance, 'error', { error: 'canceled' });
      }
    }
    pause() {}
    resume() {}
    next() {
      const item = this.queue.shift();
      if (!item) return;
      const { utterance, entry } = item;
      const duration = Math.min(options.speechMaxMs, options.speechBaseMs + options.speechPerCharMs * entry.text.length);
      const timer = window.setTimeout(() => {
        if (this.current?.utterance !== utterance) return;
        entry.startedAt = performance.now();
        fire(utterance, 'start');
        this.current.timer = window.setTimeout(() => {
          if (this.current?.utterance !== utterance) return;
          this.current = null;
          entry.endedAt = performance.now();
          entry.outcome = 'spoken';
          fire(utterance, 'end');
          this.next();
        }, duration);
      }, 30);
      this.current = { utterance, entry, timer };
    }
  }

  const synthesis = new FakeSynthesis();
  Object.defineProperty(window, 'speechSynthesis', { configurable: true, get: () => synthesis });
  Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, writable: true, value: FakeUtterance });
  // Voices "load" asynchronously in real browsers; announce them once, as they do.
  window.setTimeout(() => {
    const event = new Event('voiceschanged');
    if (typeof synthesis.onvoiceschanged === 'function') synthesis.onvoiceschanged.call(synthesis, event);
    synthesis.dispatchEvent(event);
  }, 50);

  // ---------------------------------------------------------------- microphone
  const prototype = typeof MediaDevices === 'undefined' ? null : MediaDevices.prototype;
  if (!prototype || typeof prototype.getUserMedia !== 'function') return;
  const nativeGetUserMedia = prototype.getUserMedia;

  /** Record when the stream's audio tracks stop or end; `onStop` runs once, when the last one does. */
  const watchTracks = (stream: MediaStream, entry: CaptureEntry, onStop: () => void) => {
    const tracks = stream.getAudioTracks();
    let live = tracks.length;
    for (const track of tracks) {
      const stop = track.stop.bind(track);
      let done = false;
      const once = () => {
        if (done) return;
        done = true;
        live -= 1;
        if (live <= 0 && entry.stoppedAt === null) {
          entry.stoppedAt = performance.now();
          onStop();
        }
      };
      track.stop = () => {
        stop();
        once();
      };
      track.addEventListener('ended', once);
    }
  };

  // The in-page device: one AudioContext for the page, created at the first capture (inside the
  // tap that asked for the microphone) and kept, so later captures need no new gesture.
  const binding = options.micBinding;
  let fakeContext: AudioContext | null = null;
  let samples: Promise<AudioBuffer> | null = null;
  const loadSamples = (): Promise<AudioBuffer> => {
    samples ??= (async () => {
      const call = (window as unknown as Record<string, () => Promise<MicSamples>>)[binding ?? ''];
      if (typeof call !== 'function') throw new Error('the microphone binding is missing');
      const { sampleRate, pcm16 } = await call();
      const bytes = Uint8Array.from(atob(pcm16), (char) => char.charCodeAt(0));
      const view = new DataView(bytes.buffer);
      const length = Math.floor(bytes.length / 2);
      const buffer = new AudioBuffer({ length: Math.max(1, length), sampleRate, numberOfChannels: 1 });
      const channel = buffer.getChannelData(0);
      for (let i = 0; i < length; i += 1) channel[i] = view.getInt16(i * 2, true) / 32768;
      return buffer;
    })();
    return samples;
  };

  prototype.getUserMedia = async function getUserMedia(this: MediaDevices, constraints?: MediaStreamConstraints) {
    const entry: CaptureEntry = {
      requestedAt: performance.now(),
      openedAt: null,
      error: null,
      audio: Boolean(constraints?.audio),
      stoppedAt: null,
    };
    state.captures.push(entry);
    try {
      if (!binding || !constraints?.audio || constraints.video) {
        const stream = await nativeGetUserMedia.call(this, constraints);
        entry.openedAt = performance.now();
        watchTracks(stream, entry, () => undefined);
        return stream;
      }
      fakeContext ??= new AudioContext();
      const context = fakeContext;
      const [buffer] = await Promise.all([loadSamples(), context.state === 'running' ? undefined : context.resume()]);
      const destination = context.createMediaStreamDestination();
      destination.channelCount = 1;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(destination);
      source.start(); // the file starts when capture opens; after its end the stream is silent
      entry.openedAt = performance.now();
      watchTracks(destination.stream, entry, () => {
        try {
          source.stop();
        } catch {
          // already ended
        }
        source.disconnect();
      });
      return destination.stream;
    } catch (error) {
      entry.error = error instanceof Error ? error.name || error.message : 'unknown';
      throw error;
    }
  };

  // Start fetching the samples early, so the first capture opens without delay.
  if (binding) {
    window.addEventListener('DOMContentLoaded', () => {
      loadSamples().catch(() => undefined);
    });
  }
}

export async function probeState(page: Page): Promise<ProbeState> {
  return page.evaluate(() => {
    const state = (window as unknown as { __e2e?: ProbeState }).__e2e;
    return state ? JSON.parse(JSON.stringify(state)) : { speech: [], captures: [] };
  });
}

/** `performance.now()` in the page. */
export function pageNow(page: Page): Promise<number> {
  return page.evaluate(() => performance.now());
}

/** The most recent capture that opened, or null. */
export async function lastOpenedCapture(page: Page): Promise<CaptureEntry | null> {
  const { captures } = await probeState(page);
  const opened = captures.filter((capture) => capture.openedAt !== null);
  return opened.at(-1) ?? null;
}
