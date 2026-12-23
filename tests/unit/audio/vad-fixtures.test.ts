// The VAD on every audio fixture: utterance counts and rough boundaries against the manifest.
import { describe, expect, it } from 'vitest';
import { createVadSegmenter } from '../../../src/audio';
import { concatPcm, fixtureSamples, framesOf, loadManifest, locate, RATE, silence } from './helpers/signals';

const manifest = loadManifest();

describe.each(manifest.fixtures.map((f) => [f.id, f] as const))('VAD on fixture %s', (_id, fixture) => {
  it('finds one utterance per segment, each around its segment', () => {
    const samples = fixtureSamples(fixture);
    // A second of quiet after the file, as a room would give.
    const pcm = concatPcm(samples, silence(1));
    const vad = createVadSegmenter();
    const found: Array<{ start: number; end: number }> = [];
    vad.onUtterance((u) => {
      const where = locate(u, pcm);
      expect(where, 'utterance audio comes from the fixture').not.toBeNull();
      if (where) found.push({ start: where.start / RATE, end: where.end / RATE });
    });
    for (const frame of framesOf(pcm)) vad.push(frame);

    expect(found.length, JSON.stringify(found)).toBe(fixture.segments.length);
    fixture.segments.forEach((segment, i) => {
      const u = found[i];
      expect(u).toBeDefined();
      if (!u) return;
      // Starts up to the pre-roll (plus a window) before the segment, and not after it.
      expect(u.start).toBeGreaterThanOrEqual(Math.max(0, segment.startSec - 0.4));
      expect(u.start).toBeLessThanOrEqual(segment.startSec + 0.02);
      // Ends near the segment end: the trailing pad, or slightly early where the last sound fades under -55 dBFS.
      expect(u.end).toBeGreaterThanOrEqual(segment.endSec - 0.1);
      expect(u.end).toBeLessThanOrEqual(segment.endSec + 0.35);
    });
    // In order, never overlapping.
    for (let i = 1; i < found.length; i++) expect(found[i]?.start ?? 0).toBeGreaterThanOrEqual(found[i - 1]?.end ?? 0);
  });
});

describe('VAD on the fixture set', () => {
  it('covers every kind the work order lists', () => {
    const kinds = new Set(manifest.fixtures.map((f) => f.kind));
    expect(kinds).toEqual(new Set(['utterance', 'dialogue', 'noise', 'silence']));
  });
});
