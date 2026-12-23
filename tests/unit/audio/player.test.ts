import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPcmPlayer, PLAYER_SAMPLE_RATE } from '../../../src/audio';
import { FakeContext, hostFor } from './fakes';

const chunk = (samples: number, value = 1000) => new Int16Array(samples).fill(value);

function setup(context = new FakeContext(48000)) {
  const host = hostFor(context);
  const player = createPcmPlayer({ host, leadSec: 0.05 });
  const changes: boolean[] = [];
  player.onPlayingChange((playing) => changes.push(playing));
  return { context, host, player, changes };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('PCM player', () => {
  it('unlock creates the shared context inside the tap, resumes it, and plays one silent buffer', async () => {
    const context = new FakeContext(44100, 'suspended');
    const { host, player } = setup(context);
    await player.unlock();
    expect(host.created).toBe(1);
    expect(context.resumeCalls).toBe(1);
    expect(context.sources).toHaveLength(1);
    const silent = context.sources[0];
    expect(silent?.buffer?.length).toBe(1);
    expect(Array.from(silent?.buffer?.data ?? [])).toEqual([0]);
    expect(silent?.startedAt).toBe(0);
    await player.unlock();
    expect(host.created).toBe(1);
  });

  it('schedules chunks back to back on the context clock, with no gap and no overlap', () => {
    const { context, player } = setup();
    context.currentTime = 2;
    player.enqueue(chunk(2400)); // 100 ms
    player.enqueue(chunk(1200)); // 50 ms
    player.enqueue(chunk(6000)); // 250 ms
    const starts = context.sources.map((s) => s.startedAt);
    expect(starts[0]).toBeCloseTo(2.05, 9);
    expect(starts[1]).toBeCloseTo(2.15, 9);
    expect(starts[2]).toBeCloseTo(2.2, 9);
    for (const source of context.sources) {
      expect(source.buffer?.sampleRate).toBe(PLAYER_SAMPLE_RATE);
      expect(source.connections).toContain(context.destination);
    }
    expect(context.sources[0]?.buffer?.data[0]).toBeCloseTo(1000 / 32768, 6);
  });

  it('is playing from the first enqueue until the last scheduled sample has ended', () => {
    const { context, player, changes } = setup();
    expect(player.playing).toBe(false);
    player.enqueue(chunk(2400));
    player.enqueue(chunk(2400));
    expect(player.playing).toBe(true);
    context.advance(0.16); // first ends at 0.15
    expect(player.playing).toBe(true);
    context.advance(0.1); // second ends at 0.25
    expect(player.playing).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('after an underrun, starts the next chunk a lead ahead of the clock instead of in the past', () => {
    const { context, player } = setup();
    player.enqueue(chunk(2400));
    context.advance(1);
    player.enqueue(chunk(2400));
    expect(context.sources[1]?.startedAt).toBeCloseTo(1.05, 9);
  });

  it('flush stops everything at once and reports not playing', () => {
    const { context, player, changes } = setup();
    player.enqueue(chunk(24000));
    player.enqueue(chunk(24000));
    player.flush();
    expect(player.playing).toBe(false);
    expect(context.sources.every((s) => s.stopped)).toBe(true);
    expect(changes).toEqual([true, false]);
    // A flushed source that reports ended later changes nothing.
    context.advance(5);
    expect(changes).toEqual([true, false]);
    // The next chunk starts fresh, a lead ahead.
    player.enqueue(chunk(2400));
    expect(context.sources[2]?.startedAt).toBeCloseTo(5.05, 9);
  });

  it('resumes a suspended context when a chunk arrives', () => {
    const { context, player } = setup(new FakeContext(48000, 'suspended'));
    context.resumeTo = 'suspended';
    player.enqueue(chunk(2400));
    expect(context.resumeCalls).toBeGreaterThan(0);
  });

  it('ends `playing` with a watchdog when the context clock stops (so the gate cannot stay shut)', () => {
    vi.useFakeTimers();
    const { context, player, changes } = setup();
    player.enqueue(chunk(24000)); // 1 s, but the clock never moves
    vi.advanceTimersByTime(2000);
    expect(player.playing).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(player.playing).toBe(false);
    expect(context.sources[0]?.stopped).toBe(true);
    expect(changes).toEqual([true, false]);
  });

  it('ignores empty chunks and, after close, everything', () => {
    const { context, player, changes } = setup();
    player.enqueue(new Int16Array(0));
    expect(context.sources).toHaveLength(0);
    player.close();
    player.enqueue(chunk(2400));
    expect(context.sources).toHaveLength(0);
    expect(changes).toEqual([]);
  });
});
