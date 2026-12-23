import type { HalfDuplexGate } from '../contracts';
import { createEmitter } from './emitter';

/**
 * Half-duplex gate: pure logic with injectable timers.
 *
 * `blocked` is true while any source is playing and for `tailMs` after the last one stops.
 * Default tail 500 ms, the sum of what can still reach the microphone after a sound producer
 * says it has finished:
 * - output latency: `speechSynthesis` fires `end` when it hands off the last buffer, and the
 *   speaker (or a Bluetooth route, typically 150 to 250 ms) is still playing it;
 * - capture latency: a microphone frame is 100 ms long and the worklet batches about 20 ms,
 *   so a frame that arrives just after the sound ended can hold audio from up to about 150 ms
 *   before it;
 * - room decay: the loud part of a small room's reverberation is gone within about 100 ms.
 * Shorter tails let the end of the app's own speech through on Bluetooth; much longer ones
 * clip the start of the other person's reply. The Live engine replaces gated frames with
 * zeros (D-006), so the tail never stalls a Live translation.
 */

export const DEFAULT_TAIL_MS = 500;

export interface GateTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** Looked up at call time, so test fake timers installed later still apply. */
const globalTimers: GateTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface HalfDuplexGateOptions {
  tailMs?: number;
  timers?: GateTimers;
}

export function createHalfDuplexGateImpl(options: HalfDuplexGateOptions = {}): HalfDuplexGate {
  const tailMs = Math.max(0, options.tailMs ?? DEFAULT_TAIL_MS);
  const timers = options.timers ?? globalTimers;
  const playing = new Set<string>();
  const changes = createEmitter<boolean>();
  let tail: unknown = null;
  let tailActive = false;
  let last = false;

  const isBlocked = () => playing.size > 0 || tailActive;

  const publish = () => {
    const now = isBlocked();
    if (now !== last) {
      last = now;
      changes.emit(now);
    }
  };

  const clearTail = () => {
    if (tail !== null) timers.clearTimeout(tail);
    tail = null;
    tailActive = false;
  };

  return {
    setPlaying(source, on) {
      if (on) {
        if (playing.has(source)) return;
        playing.add(source);
        clearTail();
        publish();
        return;
      }
      if (!playing.delete(source)) return;
      if (playing.size === 0) {
        clearTail();
        if (tailMs > 0) {
          tailActive = true;
          const handle = timers.setTimeout(() => {
            if (tail !== handle) return;
            tail = null;
            tailActive = false;
            publish();
          }, tailMs);
          tail = handle;
        }
      }
      publish();
    },
    get blocked() {
      return isBlocked();
    },
    onChange(listener) {
      return changes.on(listener);
    },
    reset() {
      playing.clear();
      clearTail();
      publish();
    },
  };
}
