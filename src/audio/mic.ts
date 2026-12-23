import type { MicSource } from '../contracts';
import { MicError } from '../contracts';
import { needsResume, sharedAudioContextHost, type AudioContextHost } from './context';
import { createEmitter } from './emitter';
import { createFramer, createStreamingResampler, floatToPcm16, TARGET_RATE } from './resampler';

/**
 * Microphone capture: getUserMedia → MediaStreamSource → AudioWorklet (capture.worklet.js)
 * → main thread → streaming resampler → 16 kHz mono PCM16 frames of exactly 1600 samples.
 * No MediaRecorder, no ScriptProcessorNode.
 *
 * iPhone Safari:
 * - `start()` creates or resumes the shared AudioContext and calls getUserMedia synchronously,
 *   before its first await, so both happen inside the tap.
 * - `stop()` stops the tracks (the recording indicator goes away) and disconnects the nodes,
 *   but keeps the context, so `start()` works again later outside a tap.
 * - A home-screen app may show the permission prompt again on a later start; `start()` just
 *   waits for it, and `stop()` during the prompt cancels cleanly.
 * - After start, capture that dies reports `interrupted` through `onError` and releases the
 *   microphone: a track that ends; a context that stays `suspended` or `interrupted` after one
 *   resume attempt and a 1 s grace; a track muted for 3 s; no frame for 3 s. While the page is
 *   hidden nothing is decided; when it is visible again capture gets a fresh chance first.
 * - `start()` never hangs: the worklet load and the context resume each have a deadline.
 * - A worklet that cannot be fetched (a newer build replaced it while the page was open) is
 *   `app-updated`; `unsupported` is kept for a browser that lacks the API.
 */

export const FRAME_SAMPLES = 1600;

export const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true,
    channelCount: 1,
  },
  video: false,
};

const PROCESSOR_NAME = 'mic-capture';

type NodeFactory = (context: BaseAudioContext, name: string, options: AudioWorkletNodeOptions) => AudioWorkletNode;

export interface MicSourceOptions {
  host?: AudioContextHost;
  /** Default `navigator.mediaDevices`. */
  mediaDevices?: Pick<MediaDevices, 'getUserMedia'> | null;
  /** Default `globalThis.isSecureContext`. */
  isSecureContext?: () => boolean;
  /** Default `new AudioWorkletNode(...)`. */
  createWorkletNode?: NodeFactory | null;
  /** Default: the bundled capture.worklet.js. */
  workletUrl?: string;
  /** Samples per message from the worklet. Default 1024 (about 21 ms at 48 kHz). */
  batchSize?: number;
  /**
   * How long a `suspended` or `interrupted` context may take to come back, after one attempt
   * to resume it, before capture counts as lost. Default 1000 ms.
   */
  interruptionGraceMs?: number;
  /** How long a muted track may stay muted before capture counts as lost. Default 3000 ms. */
  muteGraceMs?: number;
  /** No frame from the worklet for this long, while running and visible, counts as lost. Default 3000 ms. */
  stallMs?: number;
  /** How often the frame stall is checked. Default 500 ms. */
  stallCheckMs?: number;
  /** `start()` gives up when the context has not resumed within this. Default 5000 ms. */
  resumeTimeoutMs?: number;
  /** `start()` gives up when the worklet has not loaded within this. Default 10000 ms. */
  moduleTimeoutMs?: number;
  /** For page visibility. Default `document`. */
  document?: VisibilitySource | null;
  /** Milliseconds, for the frame stall. Default `Date.now`. */
  now?: () => number;
}

/** The part of `document` the microphone watches. */
export interface VisibilitySource {
  visibilityState: string;
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

const errorName = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'name' in error ? String((error as { name: unknown }).name) : '';
const errorMessage = (error: unknown): string =>
  typeof error === 'object' && error !== null && 'message' in error ? String((error as { message: unknown }).message) : String(error);

/**
 * Why `audioWorklet.addModule` failed, when the API itself exists. A failed fetch (the hashed
 * file is gone because a newer build was deployed while this page was open, A-12) is
 * `app-updated`: reloading fixes it. A module the browser cannot parse is `unsupported`.
 */
export function workletLoadError(error: unknown): MicError {
  const name = errorName(error);
  const message = `${name || 'Error'}: ${errorMessage(error)}`;
  const detail = `The capture worklet could not be loaded (${message}).`;
  if (name === 'SyntaxError') return new MicError('unsupported', detail, { cause: error });
  const fetchLike =
    ['AbortError', 'NetworkError', 'NotFoundError', 'TypeError'].includes(name) ||
    /load|fetch|network|module|404/i.test(errorMessage(error));
  return new MicError(fetchLike ? 'app-updated' : 'unknown', detail, { cause: error });
}

/** Resolves true if `promise` settles within `ms`, false otherwise. Never rejects. */
function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve(true);
      },
      () => {
        clearTimeout(timer);
        resolve(true);
      },
    );
  });
}

/** Map anything getUserMedia or the audio graph threw to a MicError. */
export function toMicError(error: unknown): MicError {
  if (error instanceof MicError) return error;
  const name = typeof error === 'object' && error !== null && 'name' in error ? String((error as { name: unknown }).name) : '';
  const detail =
    typeof error === 'object' && error !== null && 'message' in error ? String((error as { message: unknown }).message) : String(error);
  const message = `${name || 'Error'}: ${detail}`;
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
    case 'PermissionDeniedError':
      return new MicError('permission-denied', message, { cause: error });
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return new MicError('no-device', message, { cause: error });
    case 'NotReadableError':
    case 'TrackStartError':
      // The hardware is held by something else, typically a call.
      return new MicError('interrupted', message, { cause: error });
    default:
      return new MicError('unknown', message, { cause: error });
  }
}

function defaultMediaDevices(): Pick<MediaDevices, 'getUserMedia'> | null {
  const nav = (globalThis as { navigator?: { mediaDevices?: MediaDevices } }).navigator;
  return nav?.mediaDevices ?? null;
}

function defaultIsSecure(): boolean {
  return (globalThis as { isSecureContext?: boolean }).isSecureContext !== false;
}

function defaultNodeFactory(): NodeFactory | null {
  const Constructor = (globalThis as { AudioWorkletNode?: typeof AudioWorkletNode }).AudioWorkletNode;
  if (typeof Constructor !== 'function') return null;
  return (context, name, options) => new Constructor(context, name, options);
}

function defaultWorkletUrl(): string {
  // Vite emits the file into dist/assets with a hash and rewrites this URL for the base path.
  // `?no-inline`: without it Vite inlines a file this small as a data: URL, which
  // audioWorklet.addModule may refuse in Safari; a same-origin file is the safe choice.
  return new URL('./capture.worklet.js?no-inline', import.meta.url).href;
}

const modules = new WeakMap<BaseAudioContext, Promise<void>>();

function loadModule(context: AudioContext, url: string): Promise<void> {
  let loading = modules.get(context);
  if (!loading) {
    loading = Promise.resolve()
      .then(() => context.audioWorklet.addModule(url))
      .catch((error: unknown) => {
        modules.delete(context);
        throw error;
      });
    modules.set(context, loading);
  }
  return loading;
}

interface Session {
  stream: MediaStream;
  context: AudioContext;
  source: MediaStreamAudioSourceNode;
  node: AudioWorkletNode;
  sink: GainNode;
  cleanups: Array<() => void>;
  /** Check the context and the tracks now (called once the session is current). */
  check: () => void;
}

function defaultDocument(): VisibilitySource | null {
  return (globalThis as { document?: VisibilitySource }).document ?? null;
}

export function createMicSourceImpl(options: MicSourceOptions = {}): MicSource {
  const host = options.host ?? sharedAudioContextHost();
  const getMediaDevices = () => (options.mediaDevices === undefined ? defaultMediaDevices() : options.mediaDevices);
  const isSecure = options.isSecureContext ?? defaultIsSecure;
  const getNodeFactory = () => (options.createWorkletNode === undefined ? defaultNodeFactory() : options.createWorkletNode);
  const batchSize = options.batchSize ?? 1024;
  const graceMs = options.interruptionGraceMs ?? 1000;
  const muteGraceMs = options.muteGraceMs ?? 3000;
  const stallMs = options.stallMs ?? 3000;
  const stallCheckMs = options.stallCheckMs ?? 500;
  const resumeTimeoutMs = options.resumeTimeoutMs ?? 5000;
  const moduleTimeoutMs = options.moduleTimeoutMs ?? 10_000;
  const getDocument = () => (options.document === undefined ? defaultDocument() : options.document);
  const now = options.now ?? (() => Date.now());

  const frames = createEmitter<Int16Array>();
  const errors = createEmitter<MicError>();
  let state: 'idle' | 'starting' | 'running' = 'idle';
  let attempt = 0;
  let starting: Promise<void> | null = null;
  let session: Session | null = null;

  const stopTracks = (stream: MediaStream) => {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // Already stopped.
      }
    }
  };

  const teardown = () => {
    const s = session;
    session = null;
    if (!s) return;
    for (const cleanup of s.cleanups) {
      try {
        cleanup();
      } catch {
        // Keep tearing down.
      }
    }
    try {
      s.node.port.postMessage('stop');
    } catch {
      // The port is gone.
    }
    s.node.port.onmessage = null;
    for (const node of [s.source, s.node, s.sink]) {
      try {
        node.disconnect();
      } catch {
        // Not connected.
      }
    }
    stopTracks(s.stream);
  };

  const fail = (target: Session, error: MicError) => {
    if (session !== target) return;
    attempt++;
    state = 'idle';
    starting = null;
    teardown();
    errors.emit(error);
  };

  const build = (stream: MediaStream, context: AudioContext, factory: NodeFactory): Session => {
    const source = context.createMediaStreamSource(stream);
    const node = factory(context, PROCESSOR_NAME, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { batchSize },
    });
    // Safari only runs a worklet that is pulled by the destination; the zero gain keeps it silent.
    const sink = context.createGain();
    sink.gain.value = 0;
    source.connect(node);
    node.connect(sink);
    sink.connect(context.destination);

    const s: Session = { stream, context, source, node, sink, cleanups: [], check: () => undefined };
    const resampler = createStreamingResampler(context.sampleRate, TARGET_RATE);
    const framer = createFramer(FRAME_SAMPLES, (frame) => frames.emit(frame));
    let lastFrameAt = now();
    node.port.onmessage = (event: MessageEvent) => {
      if (session !== s) return;
      const data: unknown = event.data;
      if (!(data instanceof Float32Array) || data.length === 0) return;
      lastFrameAt = now();
      framer.push(floatToPcm16(resampler.process(data)));
    };

    // Health monitor (A-04). After a screen lock, a trip to the background or a call, capture
    // can die in several quiet ways: the context stays `suspended` or `interrupted`, the track
    // stays muted, or the worklet simply stops sending. Each is given a short grace (and the
    // context one attempt to resume), then reported as `interrupted`, so the screen never
    // sits on "Listening" with a dead microphone. Nothing is decided while the page is hidden:
    // when it is visible again, capture gets a fresh chance (a resume, a new grace) first.
    const doc = getDocument();
    const visible = () => !doc || doc.visibilityState !== 'hidden';
    const tracks = stream.getAudioTracks();
    let contextTimer: ReturnType<typeof setTimeout> | null = null;
    let muteTimer: ReturnType<typeof setTimeout> | null = null;
    let resumeTried = false;

    const clearContextTimer = () => {
      if (contextTimer !== null) clearTimeout(contextTimer);
      contextTimer = null;
    };
    const clearMuteTimer = () => {
      if (muteTimer !== null) clearTimeout(muteTimer);
      muteTimer = null;
    };

    const checkContext = () => {
      if (session !== s) return;
      const current = context.state;
      if (current === 'running') {
        clearContextTimer();
        resumeTried = false;
        return;
      }
      if (current === 'closed') {
        fail(s, new MicError('interrupted', 'The audio context closed.'));
        return;
      }
      if (!visible()) return;
      if (!resumeTried) {
        resumeTried = true;
        void host.resume({ force: true });
      }
      contextTimer ??= setTimeout(() => {
        contextTimer = null;
        if (session !== s || context.state === 'running' || !visible()) return;
        fail(s, new MicError('interrupted', `The audio context stayed ${context.state}.`));
      }, graceMs);
    };

    const checkMute = () => {
      if (session !== s) return;
      if (!tracks.some((track) => track.muted)) {
        clearMuteTimer();
        return;
      }
      if (!visible()) return;
      muteTimer ??= setTimeout(() => {
        muteTimer = null;
        if (session !== s || !tracks.some((track) => track.muted) || !visible()) return;
        fail(s, new MicError('interrupted', 'The microphone track stayed muted.'));
      }, muteGraceMs);
    };

    for (const track of tracks) {
      const onEnded = () => fail(s, new MicError('interrupted', 'The microphone track ended.'));
      track.addEventListener('ended', onEnded);
      track.addEventListener('mute', checkMute);
      track.addEventListener('unmute', checkMute);
      s.cleanups.push(() => {
        track.removeEventListener('ended', onEnded);
        track.removeEventListener('mute', checkMute);
        track.removeEventListener('unmute', checkMute);
      });
    }

    const stall = setInterval(() => {
      if (session !== s || !visible()) return;
      if (context.state !== 'running') {
        // A stopped clock explains the silence: the context path decides.
        checkContext();
        return;
      }
      if (now() - lastFrameAt >= stallMs) {
        fail(s, new MicError('interrupted', `No audio arrived from the microphone for ${Math.round(stallMs / 100) / 10} s.`));
      }
    }, stallCheckMs);

    const onVisibility = () => {
      if (session !== s || !visible()) return;
      // Back on screen: a fresh chance before anything is called dead.
      lastFrameAt = now();
      resumeTried = false;
      clearContextTimer();
      clearMuteTimer();
      checkContext();
      checkMute();
    };

    context.addEventListener('statechange', checkContext);
    doc?.addEventListener('visibilitychange', onVisibility);
    s.cleanups.push(() => {
      context.removeEventListener('statechange', checkContext);
      doc?.removeEventListener('visibilitychange', onVisibility);
      clearInterval(stall);
      clearContextTimer();
      clearMuteTimer();
    });
    s.check = () => {
      checkContext();
      checkMute();
    };
    return s;
  };

  return {
    start() {
      if (state === 'running') return Promise.resolve();
      if (state === 'starting' && starting) return starting;
      // Everything up to getUserMedia is synchronous: this must run inside the tap.
      if (!isSecure()) {
        return Promise.reject(new MicError('insecure-context', 'The page is not a secure context.'));
      }
      const mediaDevices = getMediaDevices();
      if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
        return Promise.reject(new MicError('unsupported', 'navigator.mediaDevices.getUserMedia is missing.'));
      }
      const factory = getNodeFactory();
      const context = host.ensure();
      if (!context) return Promise.reject(new MicError('unsupported', 'This browser has no AudioContext.'));
      if (!factory || !context.audioWorklet || typeof context.audioWorklet.addModule !== 'function') {
        return Promise.reject(new MicError('unsupported', 'This browser has no AudioWorklet.'));
      }
      let granted: Promise<MediaStream>;
      try {
        granted = mediaDevices.getUserMedia(MIC_CONSTRAINTS);
      } catch (error) {
        granted = Promise.reject(error);
      }
      const url = options.workletUrl ?? defaultWorkletUrl();
      const ready = loadModule(context, url);
      ready.catch(() => undefined);

      const mine = ++attempt;
      state = 'starting';
      const current = (async () => {
        let stream: MediaStream;
        try {
          stream = await granted;
        } catch (error) {
          if (mine !== attempt) return;
          state = 'idle';
          starting = null;
          throw toMicError(error);
        }
        if (mine !== attempt) {
          stopTracks(stream);
          return;
        }
        /** Give up this start: release the microphone, then report. */
        const abandon = (error: MicError): void => {
          stopTracks(stream);
          if (mine !== attempt) return;
          state = 'idle';
          starting = null;
          throw error;
        };
        // Neither the worklet load nor the resume may leave Start on "Starting" for ever (A-04).
        if (!(await settlesWithin(ready, moduleTimeoutMs))) {
          return abandon(new MicError('unknown', `The capture worklet did not load within ${moduleTimeoutMs / 1000} s.`));
        }
        try {
          await ready;
        } catch (error) {
          return abandon(workletLoadError(error));
        }
        if (mine !== attempt) {
          stopTracks(stream);
          return;
        }
        if (needsResume(context) && !(await settlesWithin(host.resume(), resumeTimeoutMs))) {
          return abandon(new MicError('unknown', `The audio context did not start within ${resumeTimeoutMs / 1000} s.`));
        }
        if (mine !== attempt) {
          stopTracks(stream);
          return;
        }
        try {
          session = build(stream, context, factory);
        } catch (error) {
          return abandon(toMicError(error));
        }
        state = 'running';
        starting = null;
        // A context that did not really resume, or a track muted from the start, is caught here.
        session.check();
      })();
      starting = current;
      return current;
    },
    stop() {
      attempt++;
      state = 'idle';
      starting = null;
      teardown();
    },
    get running() {
      return state === 'running';
    },
    onFrame(listener) {
      return frames.on(listener);
    },
    onError(listener) {
      return errors.on(listener);
    },
  };
}
