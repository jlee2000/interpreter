/**
 * A small speech-activity meter over 16 kHz microphone frames: frame energy against an
 * adaptive noise floor. The floor is the quietest frame of the last few seconds ("minimum
 * statistics"): speech always has gaps within a few seconds, steady noise does not.
 *
 * The Live engine uses it only to decide when nobody is talking (so held translations can
 * play, D-007) and to keep a row open while its speaker is still talking. It never decides
 * what is sent to the API.
 */
import { rmsOf } from './pcm';

export interface ActivityMeterOptions {
  /** Speech must be this many times the noise floor (3.2 is about 10 dB). */
  ratio?: number;
  /** Never call anything at or below this RMS speech (about -46 dBFS). */
  minRms?: number;
  /** How many recent frames the floor is taken from (60 frames of 100 ms = 6 s). */
  window?: number;
}

export class ActivityMeter {
  private readonly ratio: number;
  private readonly minRms: number;
  private readonly window: number;
  private readonly recent: number[] = [];
  private lastSpeechAt = Number.NEGATIVE_INFINITY;
  private speaking = false;

  constructor(options: ActivityMeterOptions = {}) {
    this.ratio = options.ratio ?? 3.2;
    this.minRms = options.minRms ?? 160;
    this.window = options.window ?? 60;
    this.recent.push(options.minRms ?? 160); // start by assuming a quiet room
  }

  /** Feed one frame captured at `now`. Returns true when it holds speech. */
  push(frame: Int16Array, now: number): boolean {
    const rms = rmsOf(frame);
    this.recent.push(rms);
    if (this.recent.length > this.window) this.recent.shift();
    const floor = Math.min(...this.recent);
    this.speaking = rms > Math.max(this.minRms, floor * this.ratio);
    if (this.speaking) this.lastSpeechAt = now;
    return this.speaking;
  }

  /** Milliseconds since the last frame with speech (Infinity if none yet). */
  quietFor(now: number): number {
    return now - this.lastSpeechAt;
  }

  get isSpeaking(): boolean {
    return this.speaking;
  }
}
