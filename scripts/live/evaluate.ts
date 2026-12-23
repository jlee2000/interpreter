/**
 * Turns an AT-5 run log into per-fixture checks. Pure: no API calls (the runner judges the
 * translations it collects here). Not part of the AT-5 cache key, so the checks can be
 * refined without streaming again.
 *
 * Attribution: a Live session can fall many seconds behind (docs/gemini-notes.md 1.8, and
 * up to 60 s in the AT-5 runs), so a row with source text is matched to what was played by that
 * text (both sessions transcribe the same speech), looking back up to 90 s. A row with no usable
 * source text is never credited to an earlier utterance: it is charged by time to the fixture
 * that was playing when it began (or that ended just before), so a session answering speech in
 * its own language, or a row made up during silence, counts against that fixture (audit L-01).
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
  /** The segment the row is charged to; null in a silence fixture or outside every play. */
  instance: Instance | null;
  /** The play the row is charged to. */
  play: PlayRecord | null;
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
  /**
   * Silence: rows that began during it (or are charged to it by time) and are not a late
   * arrival of an earlier utterance, and their speech audio. `earlierTailMs` is late audio of
   * earlier rows heard during it, for information.
   */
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

const NO_SPACE_LETTER = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
/** Share of a text's letters written in scripts without spaces between words. */
function noSpaceShare(text: string): number {
  const letters = Array.from(text).filter((c) => /\p{L}/u.test(c));
  return letters.length === 0 ? 0 : letters.filter((c) => NO_SPACE_LETTER.test(c)).length / letters.length;
}

/**
 * Which languages of the manifest are written mostly in scripts without spaces (from their
 * reference translations), so a translation in the wrong language can be told apart: a session
 * that writes the other language is answering speech that was not its to answer.
 */
function scriptOf(manifest: AudioManifest): Map<string, boolean> {
  const texts = new Map<string, string[]>();
  for (const f of manifest.fixtures) {
    for (const s of f.segments) {
      const other = manifest.fixtures.flatMap((x) => x.segments.map((y) => y.language)).find((l) => l !== s.language);
      if (other) texts.set(other, [...(texts.get(other) ?? []), s.referenceTranslation]);
    }
  }
  return new Map([...texts].map(([language, list]) => [language, noSpaceShare(list.join('')) > 0.5]));
}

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
/** A row is charged by time to the fixture playing when it began, or to one that ended this little before. */
export const TIME_SLACK_MS = 6_000;
/** A row that begins during silence is excused only as a clear late arrival: this much overlap... */
export const LATE_MATCH = 0.8;
/** ...with an utterance that ended at most this long before (the largest lag measured). */
export const LATE_ALLOWANCE_MS = 60_000;

/** The fixture play under way when `t` came, or the one that ended at most TIME_SLACK_MS before. */
function playAt(log: RunLog, byId: Map<string, AudioFixture>, t: number): PlayRecord | null {
  let found: PlayRecord | null = null;
  for (const play of log.plays) {
    if (!byId.has(play.id) || play.startT < 0 || play.startT > t) continue;
    if (!found || play.startT > found.startT) found = play;
  }
  return found && t <= found.endT + TIME_SLACK_MS ? found : null;
}

export function attribute(log: RunLog, instances: Instance[], manifest: AudioManifest): Attribution[] {
  const byId = new Map(manifest.fixtures.map((f) => [f.id, f]));
  return log.rows
    .filter((row) => hasWords(row.original) || hasWords(row.translation))
    .map((row): Attribution => {
      if (hasWords(row.original)) {
        const window = instances.filter((i) => i.startT <= row.at + 500 && i.startT >= row.at - MAX_LAG_MS);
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
        if (best && score >= MATCH_THRESHOLD) return { row, instance: best, play: best.play, how: 'text', score };
      }
      // No usable source text: charge it to what was playing when it began, never to an
      // earlier utterance. In a dialogue, to the turn under way.
      const play = playAt(log, byId, row.at);
      if (!play) return { row, instance: null, play: null, how: 'none', score: 0 };
      const turns = instances.filter((i) => i.play === play).sort((a, b) => a.startT - b.startT);
      const instance = [...turns].reverse().find((i) => i.startT <= row.at) ?? turns[0] ?? null;
      return { row, instance, play, how: 'time', score: 0 };
    });
}

function audioFor(log: RunLog, rowIds: Set<string>): AudioRecord[] {
  return log.audio.filter((a) => rowIds.has(a.rowId));
}

export function evaluate(log: RunLog, manifest: AudioManifest): { plays: PlayResult[]; attributions: Attribution[]; instances: Instance[] } {
  const instances = instancesOf(log, manifest);
  const attributions = attribute(log, instances, manifest);
  const noSpaceLanguage = scriptOf(manifest);
  /** The translation is written in the row's target language (by script). */
  const inTarget = (r: RowRecord) => {
    const expected = noSpaceLanguage.get(r.targetLanguage);
    return expected === undefined || !hasWords(r.translation) || noSpaceShare(r.translation) > 0.5 === expected;
  };
  const rowsOf = (instance: Instance) => attributions.filter((a) => a.instance === instance).map((a) => a.row);
  /** A clear late arrival of an earlier utterance: excused in a silence window. */
  const lateArrival = (a: Attribution | undefined) =>
    a?.how === 'text' &&
    a.instance !== null &&
    a.score >= LATE_MATCH &&
    a.instance.endT <= a.row.at &&
    a.row.at - a.instance.endT <= LATE_ALLOWANCE_MS;

  const segmentResult = (instance: Instance): SegmentResult => {
    const rows = rowsOf(instance);
    const right = (r: RowRecord) => r.sourceLanguage === instance.language && r.targetLanguage === instance.other && inTarget(r);
    const correctRows = rows.filter(right);
    const wrongRows = rows.filter((r) => !right(r));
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
      // Every row that began during the silence counts, unless it is a clear late arrival of an
      // earlier utterance; so does a row charged to the silence by time (it began just after).
      const flagged = attributions.filter(
        (a) => ((a.row.at >= from && a.row.at <= to) || (a.play === play && a.how === 'time')) && !lateArrival(a),
      );
      const flaggedIds = new Set(flagged.map((a) => a.row.id));
      const rowIds = new Set(attributions.map((a) => a.row.id));
      const inWindow = log.audio.filter((a) => a.t >= from && a.t <= to);
      // Speech audio of flagged rows, wherever it fell, and audio in the window that belongs to no row.
      const audioMs =
        log.audio.filter((a) => flaggedIds.has(a.rowId)).reduce((sum, a) => sum + a.ms, 0) +
        inWindow.filter((a) => !rowIds.has(a.rowId)).reduce((sum, a) => sum + a.ms, 0);
      const earlierTailMs = inWindow.filter((a) => rowIds.has(a.rowId) && !flaggedIds.has(a.rowId)).reduce((sum, a) => sum + a.ms, 0);
      const rows = flagged.map((a) => a.row);
      result.silence = { rows, audioMs, earlierTailMs, ok: rows.length === 0 && audioMs === 0 };
    }
    plays.push(result);
  }
  return { plays, attributions, instances };
}

/**
 * First-output latency over every spoken play: a play that got no answer counts as "no output"
 * (infinitely late), so the percentiles cannot improve by leaving failures out (audit L-06).
 */
export function latencyStats(plays: PlayResult[]): {
  plays: number;
  unanswered: number;
  /** Over all plays; null means the percentile lands on a play with no output. */
  medianMs: number | null;
  p90Ms: number | null;
  /** Over the answered plays only. */
  answeredMedianMs: number | null;
  answeredP90Ms: number | null;
} {
  const spoken = plays.filter((p) => p.fixture.kind !== 'silence');
  const all = spoken.map((p) => p.firstOutputMs ?? Number.POSITIVE_INFINITY).sort((a, b) => a - b);
  const answered = all.filter(Number.isFinite);
  const rank = (values: number[], p: number) => {
    if (values.length === 0) return null;
    const value = values[Math.min(values.length - 1, Math.max(0, Math.ceil((p / 100) * values.length) - 1))]!;
    return Number.isFinite(value) ? value : null;
  };
  return {
    plays: spoken.length,
    unanswered: all.length - answered.length,
    medianMs: rank(all, 50),
    p90Ms: rank(all, 90),
    answeredMedianMs: rank(answered, 50),
    answeredP90Ms: rank(answered, 90),
  };
}

/**
 * For each session (named by its target language): the last utterance or noise fixture played
 * whose translation that session owed, and whether it answered. A run "ends connected" only if
 * every session answered its last one: open sockets alone are not enough (audit L-05).
 */
export function lastAnswerPerSession(plays: PlayResult[]): Array<{ target: string; fixture: string; play: number; answered: boolean }> {
  const out = new Map<string, { target: string; fixture: string; play: number; answered: boolean }>();
  for (const p of plays) {
    if (p.correctSession === undefined) continue;
    const segment = p.segments[0];
    if (!segment) continue;
    out.set(segment.instance.other, {
      target: segment.instance.other,
      fixture: p.fixture.id,
      play: p.play.index,
      answered: p.segments.every((s) => s.answered),
    });
  }
  return [...out.values()].sort((a, b) => a.target.localeCompare(b.target));
}
