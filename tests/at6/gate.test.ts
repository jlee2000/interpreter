// AT-6: the half-duplex gate's timing rules, with fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHalfDuplexGate, DEFAULT_TAIL_MS } from '../../src/audio';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('half-duplex gate', () => {
  it('has a default tail of about half a second', () => {
    expect(DEFAULT_TAIL_MS).toBe(500);
  });

  it('is open when nothing has played', () => {
    expect(createHalfDuplexGate().blocked).toBe(false);
  });

  it('blocks during playback, through the tail, and opens after it', () => {
    const gate = createHalfDuplexGate({ tailMs: 500 });
    const changes: boolean[] = [];
    gate.onChange((blocked) => changes.push(blocked));
    gate.setPlaying('speech', true);
    expect(gate.blocked).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(gate.blocked).toBe(true);
    gate.setPlaying('speech', false);
    expect(gate.blocked).toBe(true);
    vi.advanceTimersByTime(499);
    expect(gate.blocked).toBe(true);
    vi.advanceTimersByTime(1);
    expect(gate.blocked).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('uses the default tail when none is given', () => {
    const gate = createHalfDuplexGate();
    gate.setPlaying('pcm', true);
    gate.setPlaying('pcm', false);
    vi.advanceTimersByTime(DEFAULT_TAIL_MS - 1);
    expect(gate.blocked).toBe(true);
    vi.advanceTimersByTime(1);
    expect(gate.blocked).toBe(false);
  });

  it('stays blocked while any of several overlapping sources plays, and starts the tail after the last', () => {
    const gate = createHalfDuplexGate({ tailMs: 300 });
    const changes: boolean[] = [];
    gate.onChange((blocked) => changes.push(blocked));
    gate.setPlaying('speech', true);
    gate.setPlaying('pcm', true);
    gate.setPlaying('speech', false);
    vi.advanceTimersByTime(1000);
    expect(gate.blocked).toBe(true);
    gate.setPlaying('pcm', false);
    vi.advanceTimersByTime(299);
    expect(gate.blocked).toBe(true);
    vi.advanceTimersByTime(1);
    expect(gate.blocked).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('restarts cleanly when a sound starts again during the tail', () => {
    const gate = createHalfDuplexGate({ tailMs: 500 });
    const changes: boolean[] = [];
    gate.onChange((blocked) => changes.push(blocked));
    gate.setPlaying('speech', true);
    gate.setPlaying('speech', false);
    vi.advanceTimersByTime(400);
    gate.setPlaying('speech', true);
    vi.advanceTimersByTime(400);
    // The first tail must not open the gate while the second sound plays.
    expect(gate.blocked).toBe(true);
    gate.setPlaying('speech', false);
    vi.advanceTimersByTime(499);
    expect(gate.blocked).toBe(true);
    vi.advanceTimersByTime(1);
    expect(gate.blocked).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('ignores a stop for a source that was not playing, and repeated starts', () => {
    const gate = createHalfDuplexGate({ tailMs: 500 });
    gate.setPlaying('speech', false);
    expect(gate.blocked).toBe(false);
    gate.setPlaying('pcm', true);
    gate.setPlaying('pcm', true);
    gate.setPlaying('pcm', false);
    vi.advanceTimersByTime(500);
    expect(gate.blocked).toBe(false);
  });

  it('reset clears every source and the tail at once', () => {
    const gate = createHalfDuplexGate({ tailMs: 500 });
    const changes: boolean[] = [];
    gate.onChange((blocked) => changes.push(blocked));
    gate.setPlaying('speech', true);
    gate.setPlaying('pcm', true);
    gate.reset();
    expect(gate.blocked).toBe(false);
    gate.setPlaying('speech', true);
    gate.setPlaying('speech', false);
    gate.reset();
    expect(gate.blocked).toBe(false);
    // The cancelled tail does not fire later.
    vi.advanceTimersByTime(1000);
    expect(changes).toEqual([true, false, true, false]);
  });

  it('opens at once with a zero tail', () => {
    const gate = createHalfDuplexGate({ tailMs: 0 });
    gate.setPlaying('speech', true);
    gate.setPlaying('speech', false);
    expect(gate.blocked).toBe(false);
  });

  it('accepts injected timers', () => {
    const pending: Array<() => void> = [];
    const gate = createHalfDuplexGate({
      tailMs: 500,
      timers: {
        setTimeout: (callback) => {
          pending.push(callback);
          return pending.length;
        },
        clearTimeout: () => undefined,
      },
    });
    gate.setPlaying('speech', true);
    gate.setPlaying('speech', false);
    expect(gate.blocked).toBe(true);
    pending.forEach((run) => run());
    expect(gate.blocked).toBe(false);
  });

  it('stops notifying a listener that unsubscribed', () => {
    const gate = createHalfDuplexGate({ tailMs: 0 });
    const seen: boolean[] = [];
    const off = gate.onChange((blocked) => seen.push(blocked));
    gate.setPlaying('speech', true);
    off();
    gate.setPlaying('speech', false);
    expect(seen).toEqual([true]);
  });
});
