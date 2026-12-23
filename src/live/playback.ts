/**
 * When translated audio is played.
 *
 * Two-way mode (decision D-007): the Live model interprets simultaneously, so its audio
 * arrives while the person is still talking. Captions stream at once, but the audio is held
 * and played only once nobody has spoken for a moment; rows play in the order they began,
 * and chunks for the row being played are appended while it plays. If the talk never
 * pauses, playback starts anyway after 60 s: the bound only stops audio piling up for ever
 * (captions keep streaming meanwhile). It used to be 15 s, which spoke over, and so silenced,
 * a quarter of every utterance longer than 20 s (audit L-03).
 *
 * Listen mode (decision D-008): play at once.
 */
import type { PcmPlayer } from '../contracts';
import type { Clock } from './clock';

export interface PlaybackOptions {
  player: PcmPlayer;
  clock: Clock;
  /** True in two-way mode: hold until a pause. */
  hold: boolean;
  /** Milliseconds since someone last spoke near the phone. */
  quietFor: () => number;
  /** Silence needed before held audio plays. */
  quietMs?: number;
  /** Held audio plays after this long even if the talk has not paused (default 60 s). */
  maxHoldMs?: number;
  /** Called whenever `isPlaying` changes, before the first chunk of a row is enqueued. */
  onChange?: () => void;
}

interface Held {
  rowId: string;
  rowAt: number;
  firstAt: number;
  chunks: Int16Array[];
}

export class PlaybackScheduler {
  readonly quietMs: number;
  readonly maxHoldMs: number;
  private readonly options: PlaybackOptions;
  private held: Held[] = [];
  private playingRow: string | null = null;
  private playingSince = 0;

  constructor(options: PlaybackOptions) {
    this.options = options;
    this.quietMs = options.quietMs ?? 600;
    this.maxHoldMs = options.maxHoldMs ?? 60000;
  }

  /** Rows waiting to be spoken, for tests. */
  get heldRows(): string[] {
    return this.held.map((h) => h.rowId);
  }

  get currentRow(): string | null {
    return this.playingRow;
  }

  /** True from the moment a row is handed to the player until the player reports it has finished. */
  get isPlaying(): boolean {
    return this.playingRow !== null;
  }

  private setPlaying(rowId: string | null): void {
    if (this.playingRow === rowId) return;
    this.playingRow = rowId;
    this.options.onChange?.();
  }

  add(rowId: string, rowAt: number, samples: Int16Array): void {
    const { player, clock } = this.options;
    if (!this.options.hold) {
      player.enqueue(samples);
      return;
    }
    if (this.playingRow === rowId) {
      player.enqueue(samples);
      return;
    }
    let entry = this.held.find((h) => h.rowId === rowId);
    if (!entry) {
      entry = { rowId, rowAt, firstAt: clock.now(), chunks: [] };
      this.held.push(entry);
      this.held.sort((a, b) => a.rowAt - b.rowAt);
    }
    entry.chunks.push(samples);
    this.poll();
  }

  /** Re-check whether held audio may play. Called on every microphone frame and on player changes. */
  poll(): void {
    if (!this.options.hold) return;
    const { player, clock } = this.options;
    const now = clock.now();
    if (this.playingRow !== null) {
      // A player that never reported playing (for example one that could not unlock) must not
      // block every later row.
      if (player.playing || now - this.playingSince < 1000) return;
      this.setPlaying(null);
    }
    const next = this.held[0];
    if (!next) return;
    if (this.options.quietFor() < this.quietMs && now - next.firstAt < this.maxHoldMs) return;
    this.held.shift();
    this.playingSince = now;
    this.setPlaying(next.rowId); // the gate closes before the first sample is queued
    for (const chunk of next.chunks) player.enqueue(chunk);
  }

  /** From `player.onPlayingChange`. */
  playingChanged(playing: boolean): void {
    if (playing) return;
    this.setPlaying(null);
    this.poll();
  }

  /** Drop held audio and stop the player. */
  flush(): void {
    this.held = [];
    this.options.player.flush();
    this.setPlaying(null);
  }
}
