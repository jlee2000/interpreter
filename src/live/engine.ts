/**
 * The Live conversation engine: the `ConversationEngine` contract over the coordinator.
 *
 * Audio path: microphone frame → (zero-filled while the half-duplex gate is closed, D-006)
 * → coordinator → every session. Sessions → rows (captions, at once) and translated audio
 * → playback scheduler (held until a pause in two-way mode, D-007; at once in Listen, D-008)
 * → shared PCM player, whose playing state closes the gate in two-way mode.
 */
import type {
  ConversationEngine,
  Direction,
  EngineDeps,
  EngineError,
  EngineEvent,
  EngineFactory,
  EngineStartOptions,
  EngineStatus,
  LanguageCode,
} from '../contracts';
import { ActivityMeter } from './activity';
import { every, systemClock, type Clock } from './clock';
import {
  Coordinator,
  type CoordinatorEvent,
  type CoordinatorTimings,
  type CoordinatorTrace,
  type NetworkStatus,
} from './coordinator';
import { MIC_ERROR_TEXT } from '../core/messages';
import { MESSAGES, micEngineError } from './errors';
import { FRAME_MS, FRAME_SAMPLES, zeroFrame } from './pcm';
import { PlaybackScheduler } from './playback';
import { scrubSecret } from './protocol';
import { openLiveSession, type LiveSession, type SocketConstructor } from './session';

export interface LiveEngineInternals {
  clock?: Clock;
  /** Opens one session. Defaults to a raw WebSocket session with the key and model from `deps`. */
  createSession?: (target: LanguageCode) => LiveSession;
  WebSocketImpl?: SocketConstructor;
  timings?: Partial<CoordinatorTimings>;
  /** Silence before held translations play (two-way mode). */
  playbackQuietMs?: number;
  /** Held translations play after this long even without a pause. */
  playbackMaxHoldMs?: number;
  /**
   * With no microphone frame for this long, zero frames keep the sessions fed (every 100 ms,
   * until real frames resume). Long enough that ordinary delivery jitter never puts silence
   * inside a word; short enough that the end of an utterance still gets translated (notes E5).
   */
  stallMs?: number;
  /** The device's network signal; `null` for none. Defaults to `navigator.onLine` and the `online` event where they exist. */
  network?: NetworkStatus | null;
  /**
   * With no microphone frame for this long the microphone is taken to be dead (screen locked,
   * app in the background, audio context suspended): the run ends with a `mic` error.
   */
  micDeadMs?: number;
  /** `mic.start()` that has not settled by then counts as failed. */
  micStartTimeoutMs?: number;
  /** Lifecycle traces, for diagnostics. */
  onTrace?: (trace: CoordinatorTrace) => void;
}

type Phase = 'new' | 'starting' | 'running' | 'stopping' | 'stopped';

export function createLiveEngineWith(deps: EngineDeps, internals: LiveEngineInternals = {}): ConversationEngine {
  const clock = internals.clock ?? systemClock;
  const stallMs = internals.stallMs ?? 500;
  const micDeadMs = internals.micDeadMs ?? 5000;
  const micStartTimeoutMs = internals.micStartTimeoutMs ?? 30000;
  const scrub = (text: string) => scrubSecret(text, deps.apiKey);
  const listeners = new Set<(event: EngineEvent) => void>();

  let phase: Phase = 'new';
  let status: EngineStatus = 'idle';
  let twoWay = true;
  let speechOutput = false;
  let direction: Direction = 'auto';
  let coordinator: Coordinator | null = null;
  let playback: PlaybackScheduler | null = null;
  const meter = new ActivityMeter();
  const unsubscribers: Array<() => void> = [];
  let stopKeepalive: (() => void) | null = null;
  let unsubscribeCoordinator: (() => void) | null = null;
  let lastSentAt = 0;
  let micTimer: unknown = null;
  /** Last real microphone frame, or when the microphone started; null until then. */
  let lastMicFrameAt: number | null = null;
  let stalled = false;

  const emit = (event: EngineEvent) => {
    if (phase === 'stopped') return;
    for (const listener of [...listeners]) listener(event);
  };

  const setStatus = (next: EngineStatus) => {
    if (status === next) return;
    status = next;
    emit({ type: 'status', status: next });
  };

  const playing = () => (playback?.isPlaying ?? false) || deps.player.playing;

  const updateStatus = () => {
    if (phase !== 'starting' && phase !== 'running') return;
    const state = coordinator?.state ?? 'connecting';
    if (state === 'reconnecting') setStatus('reconnecting');
    else if (state === 'listening' && phase === 'running') setStatus(twoWay && playing() ? 'speaking' : 'listening');
    else setStatus('starting');
  };

  /** Two-way mode: the gate is closed while anything is (or is about to be) playing. */
  const syncGate = () => {
    if (!twoWay || phase === 'stopping' || phase === 'stopped') return;
    deps.gate.setPlaying('pcm', playing());
  };

  const send = (frame: Int16Array) => {
    lastSentAt = clock.now();
    coordinator?.pushFrame(frame);
    playback?.poll();
  };

  const onFrame = (frame: Int16Array) => {
    if (phase !== 'starting' && phase !== 'running') return;
    stalled = false;
    const now = clock.now();
    lastMicFrameAt = now;
    if (deps.gate.blocked) {
      send(zeroFrame(frame.length)); // D-006: silence, never nothing
      return;
    }
    meter.push(frame, now);
    send(frame);
  };

  const keepalive = () => {
    if (phase !== 'starting' && phase !== 'running') return;
    if (lastMicFrameAt !== null && clock.now() - lastMicFrameAt >= micDeadMs) {
      fail({
        kind: 'mic',
        micError: 'interrupted',
        message: MIC_ERROR_TEXT.interrupted,
        detail: `No microphone audio for ${clock.now() - lastMicFrameAt} ms`,
      });
      return;
    }
    const since = clock.now() - lastSentAt;
    if (!stalled && since >= stallMs) stalled = true;
    if (stalled && since >= FRAME_MS) send(zeroFrame(FRAME_SAMPLES));
    else playback?.poll();
  };

  /** Release everything, synchronously. Rows still open are finalized (their events go out). */
  const teardown = () => {
    phase = 'stopping';
    if (micTimer !== null) clock.clearTimeout(micTimer);
    micTimer = null;
    for (const unsubscribe of unsubscribers.splice(0)) {
      try {
        unsubscribe();
      } catch {
        // a failing unsubscribe must not keep the microphone open
      }
    }
    stopKeepalive?.();
    stopKeepalive = null;
    try {
      deps.mic.stop();
    } catch {
      // already stopped
    }
    try {
      if (playback) playback.flush();
      else deps.player.flush();
    } catch {
      // nothing playing
    }
    deps.gate.reset();
    deps.wakeLock.release();
    coordinator?.stop(); // closes sessions with 1000; finalized rows still go out
    unsubscribeCoordinator?.();
    unsubscribeCoordinator = null;
  };

  const fail = (error: EngineError) => {
    if (phase === 'stopping' || phase === 'stopped') return;
    teardown();
    emit({ type: 'error', error: { ...error, ...(error.detail ? { detail: scrub(error.detail) } : {}) } });
    phase = 'stopped';
    listeners.clear();
  };

  const onCoordinatorEvent = (event: CoordinatorEvent) => {
    switch (event.type) {
      case 'row':
        emit({ type: 'row', row: event.row });
        break;
      case 'audio':
        if (speechOutput && (phase === 'starting' || phase === 'running')) {
          playback?.add(event.rowId, event.rowAt, event.samples);
        }
        break;
      case 'state':
        updateStatus();
        break;
      case 'notice':
        emit({ type: 'notice', message: event.message });
        break;
      case 'fatal':
        fail(event.error);
        break;
      case 'trace':
        internals.onTrace?.(event.trace);
        break;
    }
  };

  const createSession =
    internals.createSession ??
    ((target: LanguageCode) =>
      openLiveSession({
        apiKey: deps.apiKey,
        model: deps.models.liveTranslate,
        apiVersion: deps.models.apiVersion,
        targetLanguage: target,
        ...(internals.WebSocketImpl ? { WebSocketImpl: internals.WebSocketImpl } : {}),
      }));

  async function start(options: EngineStartOptions): Promise<void> {
    if (phase !== 'new') return;
    phase = 'starting';

    // iPhone Safari: audio output, speech synthesis and the microphone are unlocked by the tap
    // that called start(), so all three are touched before the first await (see the contract).
    try {
      void Promise.resolve(deps.player.unlock()).catch(() => undefined);
    } catch {
      // reported later if playback fails
    }
    try {
      deps.speech.unlock();
    } catch {
      // the Live engine does not speak with speech synthesis
    }
    let micStarted: Promise<void>;
    try {
      micStarted = Promise.resolve(deps.mic.start());
    } catch (error) {
      micStarted = Promise.reject(error);
    }
    micStarted.catch(() => undefined); // handled below
    void Promise.resolve(deps.wakeLock.acquire()).catch(() => undefined);

    twoWay = options.mode === 'two-way';
    speechOutput = options.speechOutput;
    direction = options.mode === 'listen' ? 'to-home' : options.direction;
    setStatus('starting');

    playback = new PlaybackScheduler({
      player: deps.player,
      clock,
      hold: twoWay,
      quietFor: () => meter.quietFor(clock.now()),
      ...(internals.playbackQuietMs !== undefined ? { quietMs: internals.playbackQuietMs } : {}),
      ...(internals.playbackMaxHoldMs !== undefined ? { maxHoldMs: internals.playbackMaxHoldMs } : {}),
      onChange: () => {
        syncGate();
        updateStatus();
      },
    });
    unsubscribers.push(deps.mic.onFrame(onFrame));
    unsubscribers.push(deps.mic.onError((error) => fail(micEngineError(error, scrub))));
    unsubscribers.push(
      deps.player.onPlayingChange((isPlaying) => {
        if (phase !== 'starting' && phase !== 'running') return;
        playback?.playingChanged(isPlaying);
        syncGate();
        updateStatus();
      }),
    );

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      fail({ kind: 'live-unavailable', message: MESSAGES.offline, detail: 'navigator.onLine is false' });
      return;
    }

    const network = internals.network === undefined ? browserNetwork() : internals.network;
    coordinator = new Coordinator({
      mode: options.mode,
      direction,
      home: options.home.code,
      partner: options.partner.code,
      connect: createSession,
      clock,
      ...(internals.timings ? { timings: internals.timings } : {}),
      ...(network ? { network } : {}),
    });
    unsubscribeCoordinator = coordinator.onEvent(onCoordinatorEvent);
    const ready = coordinator.start();
    lastSentAt = clock.now();
    stopKeepalive = every(clock, 50, keepalive);

    // Nothing waits for ever: a microphone that never answers ends the run too.
    const micDeadline = new Promise<never>((_, reject) => {
      micTimer = clock.setTimeout(
        () => reject(new Error(`The microphone did not start within ${micStartTimeoutMs} ms`)),
        micStartTimeoutMs,
      );
    });
    micDeadline.catch(() => undefined);
    try {
      await Promise.race([micStarted, micDeadline]);
    } catch (error) {
      fail(micEngineError(error, scrub));
      return;
    } finally {
      if (micTimer !== null) clock.clearTimeout(micTimer);
      micTimer = null;
    }
    if (phase !== 'starting') return;
    lastMicFrameAt ??= clock.now();
    const ok = await ready;
    if (!ok || phase !== 'starting') return;
    phase = 'running';
    updateStatus();
  }

  return {
    kind: 'live',
    start,
    stop() {
      if (phase === 'stopping' || phase === 'stopped') return Promise.resolve();
      if (phase === 'new') {
        phase = 'stopped';
        listeners.clear();
        return Promise.resolve();
      }
      // Synchronous: the shared microphone and player are released before stop() returns.
      teardown();
      status = 'stopped';
      for (const listener of [...listeners]) listener({ type: 'status', status: 'stopped' });
      phase = 'stopped';
      listeners.clear();
      return Promise.resolve();
    },
    setDirection(next) {
      if (!twoWay && phase !== 'new') return;
      direction = next;
      coordinator?.setDirection(next);
    },
    setSpeechOutput(on) {
      speechOutput = on;
      if (!on) playback?.flush();
      syncGate();
      updateStatus();
    },
    endTurn() {
      // The Live model has no turns to end: translation is continuous.
    },
    onEvent(listener) {
      if (phase === 'stopped') return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The browser's network signal, where it exists (not in Node). */
function browserNetwork(): NetworkStatus | undefined {
  if (typeof window === 'undefined' || typeof navigator === 'undefined' || typeof navigator.onLine !== 'boolean') {
    return undefined;
  }
  return {
    isOnline: () => navigator.onLine !== false,
    onOnline(listener) {
      window.addEventListener('online', listener);
      return () => window.removeEventListener('online', listener);
    },
  };
}

/** Live engine: Gemini Live translation sessions, streamed captions and audio. */
export const createLiveEngine: EngineFactory = (deps) => createLiveEngineWith(deps);
