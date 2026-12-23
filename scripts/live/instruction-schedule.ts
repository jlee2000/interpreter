/** The schedule streamed by scripts/live/instruction-probe.ts, shared with the replay evaluation. */
import type { AudioManifest } from '../../tests/lib/types';

/** Fixtures that failed in AT-5 for model reasons, then three that passed, as controls. */
export const TARGETS = ['ja-question', 'ja-date-time', 'ja-casual', 'ja-plans', 'en-interjection'];
export const CONTROLS = ['ja-greeting', 'en-question', 'en-numbers-price'];
export const ORDER = ['ja-greeting', 'en-question', 'ja-question', 'en-interjection', 'ja-date-time', 'en-numbers-price', 'ja-casual', 'ja-plans'];
export const LEAD_MS = 1000;
export const GAP_MS = 5000;

/** Silence after a fixture: one second more when the next one is in the same language. */
export function gapAfter(language: string, previous: string): number {
  return GAP_MS + (language === previous ? 1000 : 0);
}

/** What was queued, in order, with its length in 100 ms frames (for recordings made before play marks). */
export function scheduleItems(manifest: AudioManifest, samplesOf: (file: string) => number): Array<{ id: string; frames: number }> {
  const items = [{ id: 'gap', frames: LEAD_MS / 100 }];
  let previous = '';
  for (const id of ORDER) {
    const fixture = manifest.fixtures.find((f) => f.id === id);
    if (!fixture) throw new Error(`no fixture ${id}`);
    items.push({ id, frames: Math.max(1, Math.ceil(samplesOf(fixture.file) / 1600)) });
    items.push({ id: 'gap', frames: gapAfter(fixture.language, previous) / 100 });
    previous = fixture.language;
  }
  return items;
}
