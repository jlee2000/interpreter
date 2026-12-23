/**
 * What AT-5 streams. Changing anything here changes the AT-5 cache key (tests/at/at5.ts),
 * so a cached run is reused only for the same schedule.
 */
import type { AudioFixture, AudioManifest } from '../../tests/lib/types';

export const SCHEDULE_VERSION = 2;

/** Silence after every fixture: long enough for a translation to finish (notes: 2 to 3.6 s typically). */
export const GAP_MS = 5000;
/** The long run lasts at least this long. */
export const MAIN_RUN_MS = 10 * 60 * 1000;
/** After the last fixture and its gap, wait this much more before checking the run ended connected. */
export const END_TAIL_MS = 4000;

/**
 * The first pass plays every fixture once: utterances alternating between the two languages
 * (so consecutive fixtures go to different sessions, as in a two-way conversation), then the
 * dialogues, ordered so that the language changes at every boundary, then speech over noise
 * and the silences, interleaved. After that, utterances repeat in the same alternating order
 * until the run has lasted MAIN_RUN_MS.
 */
export function firstPass(manifest: AudioManifest): AudioFixture[] {
  const utterances = manifest.fixtures.filter((f) => f.kind === 'utterance');
  const languages = [...new Set(utterances.map((f) => f.language))];
  const byLanguage = languages.map((language) => utterances.filter((f) => f.language === language));
  const alternating: AudioFixture[] = [];
  const longest = Math.max(...byLanguage.map((list) => list.length));
  for (let i = 0; i < longest; i++) for (const list of byLanguage) if (list[i]) alternating.push(list[i]!);
  // Dialogues: an order in which each one starts in a different language from the one the
  // previous item ended in (there are only a few, so try every order).
  const all = manifest.fixtures.filter((f) => f.kind === 'dialogue');
  const first = (f: AudioFixture) => f.segments[0]?.language;
  const last = (f: AudioFixture) => f.segments[f.segments.length - 1]?.language;
  const permutations = (items: AudioFixture[]): AudioFixture[][] =>
    items.length <= 1 ? [items] : items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));
  const before = alternating[alternating.length - 1];
  const alternates = (order: AudioFixture[]) =>
    order.every((f, i) => first(f) !== (i === 0 ? before?.language : last(order[i - 1]!)));
  const dialogues = permutations(all).find(alternates) ?? all;
  const noise = manifest.fixtures.filter((f) => f.kind === 'noise');
  const silence = manifest.fixtures.filter((f) => f.kind === 'silence');
  const tail: AudioFixture[] = [];
  for (let i = 0; i < Math.max(noise.length, silence.length); i++) {
    if (silence[i]) tail.push(silence[i]!);
    if (noise[i]) tail.push(noise[i]!);
  }
  return [...alternating, ...dialogues, ...tail];
}

/** Utterances to repeat after the first pass, in order, cycling. */
export function repeats(manifest: AudioManifest): AudioFixture[] {
  return firstPass(manifest).filter((f) => f.kind === 'utterance');
}

/**
 * The forced-close run: three cycles of (two utterances that keep both sessions busy, kill,
 * one follow-up). The language changes at every step, as in a conversation.
 */
export const RECONNECT_CYCLES: Array<{ busy: [string, string]; followUp: string }> = [
  { busy: ['ja-greeting', 'en-greeting'], followUp: 'ja-question' },
  { busy: ['en-thanks', 'ja-thanks'], followUp: 'en-question' },
  { busy: ['ja-plans', 'en-plans'], followUp: 'ja-small-talk' },
];
