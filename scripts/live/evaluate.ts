/**
 * Turns an AT-5 run log into per-fixture checks. Pure: no API calls (the runner judges the
 * translations it collects here). Not part of the AT-5 cache key, so the checks can be
 * refined without streaming again.
 *
 * Attribution: a Live session can fall many seconds behind (docs/gemini-notes.md 1.8, and
 * 10 to 15 s in some runs here), so rows are matched to what was played by their source text
 * (both sessions transcribe the same speech), within a time window, not by arrival time alone.
 */
import type { AudioFixture, AudioManifest } from '../../tests/lib/types';
import type { AudioRecord, PlayRecord, RowRecord, RunLog } from './harness';

/** One spoken segment as it was actually played in the run. */
export interface Instance {
  key: string;
  play: PlayRecord;
  fixture: AudioFixture;
  segmentIndex: number;
  language: string;
  other: string;
  text: string;
  reference: string;
  /** ms from t0 */
  startT: number;
  endT: number;
}

export interface Attribution {
  row: RowRecord;
  instance: Instance | null;
  how: 'text' | 'time' | 'none';
  score: number;
}

export interface SegmentResult {
  instance: Instance;
  correctRows: RowRecord[];
  wrongRows: RowRecord[];
  wrongAudioMs: number;
  candidate: string;
  answered: boolean;
  /** ms from the start of the segment's speech to the first translated text or audio. */
  firstOutputMs: number | null;
}

export interface PlayResult {
  play: PlayRecord;
  fixture: AudioFixture;
  segments: SegmentResult[];
  /** Utterance and noise fixtures: the right session answered and the other stayed silent. */
  correctSession?: boolean;
  /** Dialogues: rows in the right order and direction, one per turn after joining. */
  dialogue?: { expected: string[]; actual: string[]; ok: boolean; orderOk: boolean };
  /** Silence: rows and speech audio that appeared during it and belong to nothing that was played. */
  silence?: { rows: RowRecord[]; audioMs: number; earlierTailMs: number; ok: boolean };
  /** First translated output after the start of the fixture's first segment. */
  firstOutputMs: number | null;
}

/** Character bigrams of normalised text. */
function bigrams(text: string): Map<string, number> {
  const clean = Array.from(text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\p{Z}\s]/gu, ''));
  const out = new Map<string, number>();
  for (let i = 0; i + 1 < clean.length; i++) {
    const gram = `${clean[i]}${clean[i + 1]}`;
    out.set(gram, (out.get(gram) ?? 0) + 1);
  }
  if (clean.length === 1) out.set(clean[0]!, 1);
  return out;
}

/** How much of `part` is found in `whole` (0 to 1): a row may hold part of a segment, or more than one. */
export function overlap(part: string, whole: string): number {
  const a = bigrams(part);
  const b = bigrams(whole);
  let total = 0;
  let shared = 0;
  for (const [gram, count] of a) {
    total += count;
    shared += Math.min(count, b.get(gram) ?? 0);
  }
  return total === 0 ? 0 : shared / total;
}

const hasWords = (text: string) => /[\p{L}\p{N}]/u.test(text);

export function instancesOf(log: RunLog, manifest: AudioManifest): Instance[] {
  const byId = new Map(manifest.fixtures.map((f) => [f.id, f]));
  const languages = [...new Set(manifest.fixtures.flatMap((f) => f.segments.map((s) => s.language)))];
  const out: Instance[] = [];
  for (const play of log.plays) {
    const fixture = byId.get(play.id);
    if (!fixture || play.startT < 0) continue;
    fixture.segments.forEach((segment, segmentIndex) => {
      out.push({
        key: `${play.index}:${segmentIndex}`,
        play,
        fixture,
        segmentIndex,
        language: segment.language,
        other: languages.find((l) => l !== segment.language) ?? '',
        text: segment.text,
        reference: segment.referenceTranslation,
        startT: play.startT + segment.startSec * 1000,
        endT: play.startT + segment.endSec * 1000,
      });
    });
  }
  return out;
}

/** Rows cannot start before their speech; a session has been seen more than a minute behind. */
const MAX_LAG_MS = 90_000;
/** Share of a row's source bigrams that must be found in a segment's text to match it. */
const MATCH_THRESHOLD = 0.5;

export function attribute(log: RunLog, instances: Instance[]): Attribution[] {
  return log.rows
    .filter((row) => hasWords(row.original) || hasWords(row.translation))
    .map((row) => {
      const window = instances.filter((i) => i.startT <= row.at + 500 && i.startT >= row.at - MAX_LAG_MS);
      if (hasWords(row.original)) {
        let best: Instance | null = null;
        let score = 0;
        for (const instance of window) {
          const s = overlap(row.original, instance.text);
          // Prefer the later instance on a tie (a repeat of the same fixture).
          if (s > score || (s === score && best && instance.startT > best.startT)) {
            best = instance;
            score = s;
          }
        }
        if (best && score >= MATCH_THRESHOLD) return { row, instance: best, how: 'text' as const, score };
      }
      // A translation without a usable source transcript: the latest segment in its source
      // language that had started.
      const byTime = window.filter((i) => i.language === row.sourceLanguage).sort((a, b) => b.startT - a.startT)[0];
      return byTime ? { row, instance: byTime, how: 'time' as const, score: 0 } : { row, instance: null, how: 'none' as const, score: 0 };
    });
}

function audioFor(log: RunLog, rowIds: Set<string>): AudioRecord[] {
  return log.audio.filter((a) => rowIds.has(a.rowId));
}

export function evaluate(log: RunLog, manifest: AudioManifest): { plays: PlayResult[]; attributions: Attribution[]; instances: Instance[] } {
  const instances = instancesOf(log, manifest);
  const attributions = attribute(log, instances);
  const rowsOf = (instance: Instance) => attributions.filter((a) => a.instance === instance).map((a) => a.row);
  const attributedIds = new Set(attributions.filter((a) => a.instance).map((a) => a.row.id));

  const segmentResult = (instance: Instance): SegmentResult => {
    const rows = rowsOf(instance);
    const correctRows = rows.filter((r) => r.sourceLanguage === instance.language && r.targetLanguage === instance.other);
    const wrongRows = rows.filter((r) => !(r.sourceLanguage === instance.language && r.targetLanguage === instance.other));
    const wrongAudioMs = audioFor(log, new Set(wrongRows.map((r) => r.id))).reduce((sum, a) => sum + a.ms, 0);
    const candidate = correctRows
      .map((r) => r.translation)
      .filter(hasWords)
      .join(' ');
    const firstText = correctRows.map((r) => r.firstTranslationT).filter((t): t is number => t !== null);
    const firstAudio = audioFor(log, new Set(correctRows.map((r) => r.id))).map((a) => a.t);
    const first = Math.min(...firstText, ...firstAudio);
    return {
      instance,
      correctRows,
      wrongRows,
      wrongAudioMs,
      candidate,
      answered: hasWords(candidate),
      firstOutputMs: Number.isFinite(first) ? Math.round(first - instance.startT) : null,
    };
  };

  const plays: PlayResult[] = [];
  const byId = new Map(manifest.fixtures.map((f) => [f.id, f]));
  for (const play of log.plays) {
    const fixture = byId.get(play.id);
    if (!fixture || play.startT < 0) continue;
    const mine = instances.filter((i) => i.play === play);
    const segments = mine.map(segmentResult);
    const result: PlayResult = { play, fixture, segments, firstOutputMs: segments[0]?.firstOutputMs ?? null };
    if (fixture.kind === 'utterance' || fixture.kind === 'noise') {
      result.correctSession = segments.every((s) => s.answered && s.wrongRows.length === 0 && s.wrongAudioMs === 0);
    }
    if (fixture.kind === 'dialogue') {
      const expected = mine.map((i) => `${i.language}->${i.other}`);
      const rows = segments
        .flatMap((s) => [...s.correctRows, ...s.wrongRows].map((row) => ({ row, index: s.instance.segmentIndex })))
        .sort((a, b) => a.row.at - b.row.at);
      const actual: string[] = [];
      for (const { row } of rows) {
        const direction = `${row.sourceLanguage}->${row.targetLanguage}`;
        if (actual[actual.length - 1] !== direction) actual.push(direction);
      }
      const indices = rows.map((r) => r.index);
      const orderOk = indices.every((index, i) => i === 0 || index >= indices[i - 1]!);
      const everyTurn = segments.every((s) => s.correctRows.length > 0);
      result.dialogue = {
        expected,
        actual,
        orderOk,
        ok: orderOk && everyTurn && actual.length === expected.length && actual.every((d, i) => d === expected[i]),
      };
    }
    if (fixture.kind === 'silence') {
      const from = play.startT;
      const to = play.endT + 1500;
      const rows = log.rows.filter((r) => r.at >= from + 1000 && r.at <= to && !attributedIds.has(r.id));
      const inWindow = log.audio.filter((a) => a.t >= from && a.t <= to);
      const ownIds = new Set(rows.map((r) => r.id));
      const audioMs = inWindow.filter((a) => ownIds.has(a.rowId) || !attributedIds.has(a.rowId)).reduce((s, a) => s + a.ms, 0);
      const earlierTailMs = inWindow.filter((a) => attributedIds.has(a.rowId)).reduce((s, a) => s + a.ms, 0);
      result.silence = { rows, audioMs, earlierTailMs, ok: rows.length === 0 && audioMs === 0 };
    }
    plays.push(result);
  }
  return { plays, attributions, instances };
}
