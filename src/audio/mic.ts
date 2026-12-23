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
 * - A track that ends, or a context that stays `interrupted` (a phone call), after start
 *   reports `interrupted` through `onError` and releases the microphone.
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
  /** How long an `interrupted` context may take to come back before it counts as lost. Default 1000 ms. */
  interruptionGraceMs?: number;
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
}

export function createMicSourceImpl(options: MicSourceOptions = {}): MicSource {
  const host = options.host ?? sharedAudioContextHost();
  const getMediaDevices = () => (options.mediaDevices === undefined ? defaultMediaDevices() : options.mediaDevices);
  const isSecure = options.isSecureContext ?? defaultIsSecure;
  const getNodeFactory = () => (options.createWorkletNode === undefined ? defaultNodeFactory() : options.createWorkletNode);
  const batchSize = options.batchSize ?? 1024;
  const graceMs = options.interruptionGraceMs ?? 1000;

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

    const s: Session = { stream, context, source, node, sink, cleanups: [] };
    const resampler = createStreamingResampler(context.sampleRate, TARGET_RATE);
    const framer = createFramer(FRAME_SAMPLES, (frame) => frames.emit(frame));
    node.port.onmessage = (event: MessageEvent) => {
      if (session !== s) return;
      const data: unknown = event.data;
      if (!(data instanceof Float32Array) || data.length === 0) return;
      framer.push(floatToPcm16(resampler.process(data)));
    };

    for (const track of stream.getAudioTracks()) {
      const onEnded = () => fail(s, new MicError('interrupted', 'The microphone track ended.'));
      track.addEventListener('ended', onEnded);
      s.cleanups.push(() => track.removeEventListener('ended', onEnded));
    }

    let grace: ReturnType<typeof setTimeout> | null = null;
    const onState = () => {
      if (session !== s) return;
      const now = context.state;
      if (now === 'running') {
        if (grace !== null) clearTimeout(grace);
        grace = null;
        return;
      }
      if (now === 'closed') {
        fail(s, new MicError('interrupted', 'The audio context closed.'));
        return;
      }
      void host.resume();
      if (now === 'interrupted' && grace === null) {
        grace = setTimeout(() => {
          grace = null;
          if (session === s && context.state !== 'running') {
            fail(s, new MicError('interrupted', `The audio context is ${context.state}.`));
          }
        }, graceMs);
      }
    };
    context.addEventListener('statechange', onState);
    s.cleanups.push(() => {
      context.removeEventListener('statechange', onState);
      if (grace !== null) clearTimeout(grace);
    });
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
      if (!factory || !context.audioWorklet) {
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
        try {
          await ready;
        } catch (error) {
          stopTracks(stream);
          if (mine !== attempt) return;
          state = 'idle';
          starting = null;
          throw new MicError('unsupported', `The capture worklet could not be loaded: ${toMicError(error).message}`, {
            cause: error,
          });
        }
        if (needsResume(context)) await host.resume();
        if (mine !== attempt) {
          stopTracks(stream);
          return;
        }
        try {
          session = build(stream, context, factory);
        } catch (error) {
          stopTracks(stream);
          state = 'idle';
          starting = null;
          throw toMicError(error);
        }
        state = 'running';
        starting = null;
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
