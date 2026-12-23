/**
 * Translated audio from a Live session streams continuously, silent or not
 * (docs/gemini-notes.md 1.5). This keeps only phrases: chunks with speech in them, plus the
 * short pauses between them. Leading and trailing silence is dropped.
 */
import { OUTPUT_SAMPLE_RATE, peakOf, SPEECH_PEAK } from './pcm';

export interface PhraseTrimmerOptions {
  /** A silent stretch longer than this ends the phrase; shorter ones are kept as pauses. */
  maxPauseMs?: number;
  speechPeak?: number;
  sampleRate?: number;
}

export class PhraseTrimmer {
  private readonly maxPauseMs: number;
  private readonly speechPeak: number;
  private readonly sampleRate: number;
  private inPhrase = false;
  private pending: Int16Array[] = [];
  private pendingMs = 0;

  constructor(options: PhraseTrimmerOptions = {}) {
    this.maxPauseMs = options.maxPauseMs ?? 750;
    this.speechPeak = options.speechPeak ?? SPEECH_PEAK;
    this.sampleRate = options.sampleRate ?? OUTPUT_SAMPLE_RATE;
  }

  /** Feed one chunk. Returns the chunks to play now (empty while silent). */
  push(chunk: Int16Array): Int16Array[] {
    if (peakOf(chunk) > this.speechPeak) {
      const out = this.inPhrase ? [...this.pending, chunk] : [chunk];
      this.pending = [];
      this.pendingMs = 0;
      this.inPhrase = true;
      return out;
    }
    if (!this.inPhrase) return [];
    this.pending.push(chunk);
    this.pendingMs += (chunk.length / this.sampleRate) * 1000;
    if (this.pendingMs > this.maxPauseMs) this.reset();
    return [];
  }

  reset(): void {
    this.inPhrase = false;
    this.pending = [];
    this.pendingMs = 0;
  }
}

export const durationMs = (samples: number, sampleRate = OUTPUT_SAMPLE_RATE): number => (samples / sampleRate) * 1000;
