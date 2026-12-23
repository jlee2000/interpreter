// STUB written by the orchestrator so the project typechecks while modules are built in parallel.
// The audio builder replaces this file and keeps these export names and signatures.
import type { HalfDuplexGate, MicSource, PcmPlayer, SpeechOutput, VadSegmenter, WakeLock } from '../contracts';

const notBuilt = (): never => {
  throw new Error('src/audio is not built yet');
};

export interface GateOptions {
  /** How long `blocked` stays true after the last sound ends. */
  tailMs?: number;
}

export interface VadOptions {
  /** Silence that ends an utterance. */
  endSilenceMs?: number;
  /** Shorter bursts are ignored. */
  minSpeechMs?: number;
  /** An utterance is cut here even without a pause. */
  maxUtteranceMs?: number;
  /** Audio kept before the detected start. */
  preRollMs?: number;
}

export function createMicSource(): MicSource {
  return notBuilt();
}
export function createPcmPlayer(): PcmPlayer {
  return notBuilt();
}
export function createSpeechOutput(): SpeechOutput {
  return notBuilt();
}
export function createHalfDuplexGate(_options?: GateOptions): HalfDuplexGate {
  return notBuilt();
}
export function createWakeLock(): WakeLock {
  return notBuilt();
}
export function createVadSegmenter(_options?: VadOptions): VadSegmenter {
  return notBuilt();
}
/** 16-bit PCM mono to a WAV file (44-byte header). */
export function encodeWav(_pcm: Int16Array, _sampleRate: number): Uint8Array {
  return notBuilt();
}
/** Resample mono float audio to 16 kHz PCM16. */
export function resampleTo16k(_input: Float32Array, _inputRate: number): Int16Array {
  return notBuilt();
}
