/**
 * The audio layer: capture, resampling, WAV, voice activity detection, playback, speech
 * synthesis, the half-duplex gate and the wake lock. Algorithms are pure modules with unit
 * tests; the browser glue is thin. See each file for the iPhone Safari details it handles.
 */
import type { HalfDuplexGate, MicSource, PcmPlayer, SpeechOutput, VadSegmenter, WakeLock } from '../contracts';
import { createHalfDuplexGateImpl, type GateTimers } from './gate';
import { createMicSourceImpl, type MicSourceOptions } from './mic';
import { createPcmPlayerImpl, type PcmPlayerOptions } from './player';
import { createSpeechOutputImpl, type SpeechOutputOptions } from './speech';
import { createVadSegmenterImpl, type VadOptions } from './vad';
import { createWakeLockImpl, type WakeLockOptions } from './wakelock';

export interface GateOptions {
  /** How long `blocked` stays true after the last sound ends. Default 500 ms (see gate.ts). */
  tailMs?: number;
  /** Injectable timers, for tests. */
  timers?: GateTimers;
}

export type { VadOptions, MicSourceOptions, PcmPlayerOptions, SpeechOutputOptions, WakeLockOptions, GateTimers };

/** One per app. The first `start()` must come from a tap. */
export function createMicSource(options?: MicSourceOptions): MicSource {
  return createMicSourceImpl(options);
}
/** One per app. `unlock()` must come from a tap. */
export function createPcmPlayer(options?: PcmPlayerOptions): PcmPlayer {
  return createPcmPlayerImpl(options);
}
/** One per app. `unlock()` must come from a tap. */
export function createSpeechOutput(options?: SpeechOutputOptions): SpeechOutput {
  return createSpeechOutputImpl(options);
}
/** One per engine. */
export function createHalfDuplexGate(options?: GateOptions): HalfDuplexGate {
  return createHalfDuplexGateImpl(options);
}
export function createWakeLock(options?: WakeLockOptions): WakeLock {
  return createWakeLockImpl(options);
}
export function createVadSegmenter(options?: VadOptions): VadSegmenter {
  return createVadSegmenterImpl(options);
}

export { encodeWav, WAV_HEADER_BYTES } from './wav';
export {
  resampleTo16k,
  createStreamingResampler,
  createFramer,
  floatToPcm16,
  pcm16ToFloat,
  TARGET_RATE,
  type StreamingResampler,
  type Framer,
} from './resampler';
export { DEFAULT_TAIL_MS } from './gate';
export { VAD_DEFAULTS, VAD_WINDOW_MS, createVadSegmenterImpl, type VadWindowInfo, type VadSegmenterWithInspection } from './vad';
export { FRAME_SAMPLES, MIC_CONSTRAINTS, toMicError, workletLoadError, type VisibilitySource } from './mic';
export { PLAYER_SAMPLE_RATE } from './player';
export { pickVoice, SPEECH_GUARDS, type SpeechGuards } from './speech';
export { createAudioContextHost, sharedAudioContextHost, type AudioContextHost } from './context';
