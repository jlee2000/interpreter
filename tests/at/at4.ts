/**
 * AT-4: the Standard engine on every audio fixture.
 *
 * Each fixture is pushed in 1600-sample frames, faster than real time, through the real
 * Standard engine (real VAD, real gate) with a fake microphone, fake speech and player, and
 * the real Gemini service on the cached transport (`ctx.gemini()`), direction `auto`.
 * After the file, one second of digital silence is pushed, as a room would give; `endTurn`
 * is never used, so the VAD has to find every end itself.
 *
 * Each utterance the engine sends is located in the fixture by exact sample match (the VAD
 * copies samples unchanged) and assigned to the segment it overlaps most. Rows are tied to
 * the call that produced them. Checks, per WORK_ORDER.md section 8:
 * - detected language correct on every segment (each row's `sourceLanguage`, and its target);
 * - transcript similarity at least 0.85 on every segment;
 * - translation judged (tests/judges/translation.md, `speech: true`), at least 90% of segments;
 * - silence fixtures produce no row;
 * - dialogues produce one row per segment, in order and direction.
 * A segment split into several utterances has its rows joined for the text checks; the split
 * is a metric, and for a dialogue a failure of the row count. Calls run one at a time.
 */
import type {
  ConversationRow,
  EngineError,
  EngineEvent,
  GeminiService,
  ModelConfig,
  UtteranceTranslation,
} from '../../src/contracts';
import { createStandardEngine, type StandardEngineOptions } from '../../src/engines/standard';
import { createHalfDuplexGate } from '../../src/audio';
import { HOME_LANGUAGE, partnerByCode } from '../../src/config/languages';
import { FakeMic, FakePlayer, FakeSpeech, FakeWakeLock } from '../unit/standard/fakes';
import { bestSimilarity, loadAudioManifest, makeResult, pct, readFixture, wavSamples, type AtContext } from '../lib/at';
import type { AtFailure, AtResult, AudioFixture, AudioSegment } from '../lib/types';

const ID = 'AT-4';
const TITLE = 'Standard engine on every audio fixture';
const RATE = 16000;
const FRAME = 1600;
export const SIMILARITY_BAR = 0.85;
export const JUDGE_BAR_PCT = 90;
/** Seconds of digital silence pushed after each file. */
const TRAILING_SILENCE_SEC = 1;
/** Give up on one fixture after this long (sequential calls with backoff can be slow). */
const FIXTURE_TIMEOUT_MS = 10 * 60_000;

// ---------- Driving the engine ----------

export interface CallRecord {
  index: number;
  /** Where the utterance sits in the fixture, in seconds; null when it could not be located. */
  startSec: number | null;
  endSec: number | null;
  durationSec: number;
  direction: string;
  result?: UtteranceTranslation;
  error?: string;
  /** Rows the engine showed for this call (zero or one). */
  rowIds: string[];
}

export interface FixtureRun {
  calls: CallRecord[];
  rows: ConversationRow[];
  /** Row id to the call that produced it. */
  rowCall: Map<string, number>;
  notices: string[];
  errors: EngineError[];
  spoken: Array<{ text: string; locale: string }>;
  timedOut: boolean;
}

/** Where `utterance` sits in `source`, by exact match of its first non-zero samples. */
export function locateSamples(utterance: Int16Array, source: Int16Array): { start: number; end: number } | null {
  let k = 0;
  while (k < utterance.length && utterance[k] === 0) k++;
  const probe = Math.min(64, utterance.length - k);
  if (probe <= 0) return null;
  const first = utterance[k];
  outer: for (let i = 0; i + probe <= source.length; i++) {
    if (source[i] !== first) continue;
    for (let j = 1; j < probe; j++) if (source[i + j] !== utterance[k + j]) continue outer;
    return { start: i - k, end: i - k + utterance.length };
  }
  return null;
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function driveFixture(
  samples: Int16Array,
  service: GeminiService,
  models: ModelConfig,
  engineOptions: StandardEngineOptions = {},
): Promise<FixtureRun> {
  const run: FixtureRun = { calls: [], rows: [], rowCall: new Map(), notices: [], errors: [], spoken: [], timedOut: false };
  let pending = 0;
  let lastResolved = -1;

  const recording: GeminiService = {
    ...service,
    translateUtterance: async (wav, options) => {
      const pcm = wavSamples(wav);
      const where = locateSamples(pcm, samples);
      const record: CallRecord = {
        index: run.calls.length,
        startSec: where ? where.start / RATE : null,
        endSec: where ? where.end / RATE : null,
        durationSec: pcm.length / RATE,
        direction: options.direction,
        rowIds: [],
      };
      run.calls.push(record);
      pending++;
      try {
        const result = await service.translateUtterance(wav, options);
        record.result = result;
        return result;
      } catch (error) {
        record.error = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
        throw error;
      } finally {
        pending--;
        lastResolved = record.index;
      }
    },
  };

  const mic = new FakeMic();
  const speech = new FakeSpeech();
  speech.audible = false; // records what would be spoken; never closes the gate
  const engine = createStandardEngine(
    {
      mic,
      player: new FakePlayer(),
      speech,
      gate: createHalfDuplexGate(),
      wakeLock: new FakeWakeLock(),
      gemini: recording,
      apiKey: '',
      models,
    },
    // The test transport backs off for up to 90 s on HTTP 429; the app's 20 s deadline per
    // utterance (unit-tested) must not turn that into a skipped segment here.
    { utteranceTimeoutMs: FIXTURE_TIMEOUT_MS, ...engineOptions },
  );
  let status = 'idle';
  let ended = false;
  engine.onEvent((event: EngineEvent) => {
    if (event.type === 'status') status = event.status;
    if (event.type === 'row') {
      run.rows.push(event.row);
      run.rowCall.set(event.row.id, lastResolved);
      run.calls[lastResolved]?.rowIds.push(event.row.id);
    }
    if (event.type === 'notice') run.notices.push(event.message);
    if (event.type === 'error') {
      run.errors.push(event.error);
      ended = true;
    }
  });

  await engine.start({
    mode: 'two-way',
    direction: 'auto',
    home: HOME_LANGUAGE,
    partner: partnerByCode('ja'),
    speechOutput: true,
  });

  const total = samples.length + TRAILING_SILENCE_SEC * RATE;
  for (let offset = 0, n = 0; offset < total && !ended; offset += FRAME, n++) {
    const frame = new Int16Array(FRAME);
    if (offset < samples.length) frame.set(samples.subarray(offset, Math.min(samples.length, offset + FRAME)));
    mic.push(frame);
    if (n % 10 === 9) await yieldToEventLoop();
  }

  const deadline = Date.now() + FIXTURE_TIMEOUT_MS;
  while (!ended && (pending > 0 || status !== 'listening')) {
    if (Date.now() > deadline) {
      run.timedOut = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  await engine.stop();
  run.spoken = speech.spoken.map((s) => ({ text: s.text, locale: s.locale }));
  return run;
}

// ---------- Checking ----------

export interface SegmentReport {
  index: number;
  language: string;
  text: string;
  referenceTranslation: string;
  /** Calls (utterances) assigned to this segment. */
  calls: number[];
  rows: Array<Pick<ConversationRow, 'sourceLanguage' | 'targetLanguage' | 'original' | 'translation'>>;
  original: string;
  translation: string;
  languageOk: boolean;
  similarity: number;
  similarityOk: boolean;
  split: boolean;
  judge?: { pass: boolean; reason: string };
}

export interface FixtureReport {
  id: string;
  kind: AudioFixture['kind'];
  segments: SegmentReport[];
  calls: CallRecord[];
  rows: ConversationRow[];
  /** Rows whose utterance overlaps no segment. */
  strayRows: number;
  /** Calls that overlap more than one segment. */
  merges: number;
  rowCountOk: boolean;
  orderOk: boolean;
  spokenOk: boolean;
  notices: string[];
  errors: EngineError[];
  failures: AtFailure[];
}

const otherLanguage = (language: string) => (language === HOME_LANGUAGE.code ? partnerByCode('ja').code : HOME_LANGUAGE.code);
const speechLocaleOf = (code: string) => (code === HOME_LANGUAGE.code ? HOME_LANGUAGE.speechLocale : partnerByCode(code).speechLocale);

function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

/** Exact checks for one fixture. Judge verdicts are added later by `judgeFixture`. */
export function checkFixture(fixture: AudioFixture, run: FixtureRun): FixtureReport {
  const failures: AtFailure[] = [];
  const segmentOfCall = new Map<number, number>();
  let merges = 0;
  for (const call of run.calls) {
    if (call.startSec === null || call.endSec === null) continue;
    let best = -1;
    let bestOverlap = 0;
    let touched = 0;
    fixture.segments.forEach((segment, i) => {
      const o = overlap(call.startSec ?? 0, call.endSec ?? 0, segment.startSec, segment.endSec);
      if (o > 0.15) touched++;
      if (o > bestOverlap) {
        bestOverlap = o;
        best = i;
      }
    });
    if (touched > 1) merges++;
    if (best >= 0) segmentOfCall.set(call.index, best);
  }

  const rowsOfCall = (index: number) => run.rows.filter((row) => run.rowCall.get(row.id) === index);
  let strayRows = 0;
  for (const row of run.rows) {
    const call = run.rowCall.get(row.id);
    if (call === undefined || !segmentOfCall.has(call)) strayRows++;
  }

  const segments: SegmentReport[] = fixture.segments.map((segment: AudioSegment, index) => {
    const calls = run.calls.filter((c) => segmentOfCall.get(c.index) === index).map((c) => c.index);
    const rows = calls.flatMap(rowsOfCall);
    const original = rows.map((r) => r.original).join(' ');
    const translation = rows.map((r) => r.translation).join(' ');
    const target = otherLanguage(segment.language);
    const languageOk = rows.length > 0 && rows.every((r) => r.sourceLanguage === segment.language && r.targetLanguage === target);
    const similarity = rows.length > 0 ? bestSimilarity(original, segment.text, segment.acceptedTranscripts ?? []) : 0;
    const report: SegmentReport = {
      index,
      language: segment.language,
      text: segment.text,
      referenceTranslation: segment.referenceTranslation,
      calls,
      rows: rows.map(({ sourceLanguage, targetLanguage, original: o, translation: t }) => ({
        sourceLanguage,
        targetLanguage,
        original: o,
        translation: t,
      })),
      original,
      translation,
      languageOk,
      similarity: Math.round(similarity * 1000) / 1000,
      similarityOk: similarity >= SIMILARITY_BAR,
      split: calls.length > 1,
    };
    const input = `${fixture.id} #${index + 1}`;
    if (rows.length === 0) {
      const results = calls.map((c) => run.calls[c]?.result ?? run.calls[c]?.error).filter(Boolean);
      failures.push({
        input,
        expected: `a row for "${segment.text}" (${segment.language})`,
        actual: calls.length === 0 ? 'the VAD sent no utterance for this segment' : `no row; the service returned ${JSON.stringify(results)}`,
      });
    } else {
      if (!languageOk) {
        failures.push({
          input,
          expected: `${segment.language} -> ${target}`,
          actual: rows.map((r) => `${r.sourceLanguage} -> ${r.targetLanguage}`).join(', '),
          reason: 'detected language',
        });
      }
      if (!report.similarityOk) {
        failures.push({
          input,
          expected: segment.text,
          actual: original,
          reason: `transcript similarity ${report.similarity} < ${SIMILARITY_BAR}`,
        });
      }
    }
    return report;
  });

  let rowCountOk = true;
  let orderOk = true;
  if (fixture.kind === 'silence') {
    rowCountOk = run.rows.length === 0;
    if (!rowCountOk) {
      failures.push({
        input: fixture.id,
        expected: 'no row',
        actual: run.rows.map((r) => `"${r.original}"`).join(', '),
        reason: 'silence produced a row',
      });
    }
  } else if (fixture.kind === 'dialogue') {
    rowCountOk = run.rows.length === fixture.segments.length && segments.every((s) => s.rows.length === 1);
    const order = run.rows.map((row) => segmentOfCall.get(run.rowCall.get(row.id) ?? -1) ?? -1);
    orderOk = order.every((segmentIndex, i) => segmentIndex === i);
    if (!rowCountOk) {
      failures.push({
        input: fixture.id,
        expected: `${fixture.segments.length} rows, one per turn`,
        actual: `${run.rows.length} rows; utterances per turn: ${segments.map((s) => s.calls.length).join(', ')}`,
        reason: 'dialogue row count',
      });
    } else if (!orderOk) {
      failures.push({
        input: fixture.id,
        expected: `turns in order 1..${fixture.segments.length}`,
        actual: `rows map to turns ${order.map((i) => i + 1).join(', ')}`,
        reason: 'dialogue order',
      });
    }
  }
  if (strayRows > 0 && fixture.kind !== 'silence') {
    failures.push({
      input: fixture.id,
      expected: 'rows only for speech',
      actual: `${strayRows} row(s) from audio outside every segment`,
      reason: 'stray row',
    });
  }
  for (const error of run.errors) {
    failures.push({ input: fixture.id, expected: 'no engine error', actual: `${error.kind}: ${error.detail ?? error.message}` });
  }
  if (run.timedOut) failures.push({ input: fixture.id, expected: 'the engine finishes', actual: 'timed out' });

  // What would have been spoken: each row's translation in its target language's locale.
  const spokenOk =
    run.spoken.length === run.rows.filter((r) => r.translation).length &&
    run.spoken.every((s, i) => s.locale === speechLocaleOf(run.rows.filter((r) => r.translation)[i]?.targetLanguage ?? ''));

  return {
    id: fixture.id,
    kind: fixture.kind,
    segments,
    calls: run.calls,
    rows: run.rows,
    strayRows,
    merges,
    rowCountOk,
    orderOk,
    spokenOk,
    notices: run.notices,
    errors: run.errors,
    failures,
  };
}

export type JudgeFn = (payload: Record<string, unknown>) => Promise<{ pass: boolean; reason: string }>;

/** Judge every segment that has a row. Sequential. */
export async function judgeFixture(report: FixtureReport, judge: JudgeFn): Promise<void> {
  for (const segment of report.segments) {
    if (segment.rows.length === 0) continue;
    const verdict = await judge({
      sourceLanguage: segment.language,
      targetLanguage: otherLanguage(segment.language),
      source: segment.text,
      reference: segment.referenceTranslation,
      candidate: segment.translation,
      speech: true,
    });
    segment.judge = { pass: verdict.pass, reason: verdict.reason };
    if (!verdict.pass) {
      report.failures.push({
        input: `${report.id} #${segment.index + 1}`,
        expected: segment.referenceTranslation,
        actual: segment.translation,
        reason: `judge: ${verdict.reason}`,
      });
    }
  }
}

export interface Summary {
  status: 'PASS' | 'FAIL';
  summary: string;
  metrics: Record<string, number | string | boolean>;
  failures: AtFailure[];
}

export function summarise(reports: FixtureReport[]): Summary {
  const segments = reports.flatMap((r) => r.segments);
  const withRows = segments.filter((s) => s.rows.length > 0);
  const languageOk = segments.filter((s) => s.languageOk).length;
  const similarityOk = segments.filter((s) => s.similarityOk).length;
  const judged = segments.filter((s) => s.judge);
  const judgePassed = segments.filter((s) => s.judge?.pass).length;
  // A segment with no row counts as a failed translation.
  const judgePct = pct(judgePassed, segments.length);
  const silence = reports.filter((r) => r.kind === 'silence');
  const dialogues = reports.filter((r) => r.kind === 'dialogue');
  const similarities = withRows.map((s) => s.similarity);
  const failures = reports.flatMap((r) => r.failures);

  const checks = {
    language: languageOk === segments.length,
    similarity: similarityOk === segments.length,
    judge: judgePct >= JUDGE_BAR_PCT,
    silence: silence.every((r) => r.rowCountOk),
    dialogues: dialogues.every((r) => r.rowCountOk && r.orderOk),
    noStray: reports.every((r) => r.strayRows === 0 || r.kind === 'silence'),
    noErrors: reports.every((r) => r.errors.length === 0 && !r.failures.some((f) => f.actual === 'timed out')),
  };
  const ok = Object.values(checks).every(Boolean);
  const metrics: Record<string, number | string | boolean> = {
    fixtures: reports.length,
    segments: segments.length,
    utterancesSent: reports.reduce((n, r) => n + r.calls.length, 0),
    rows: reports.reduce((n, r) => n + r.rows.length, 0),
    languageCorrect: languageOk,
    languageCorrectPct: pct(languageOk, segments.length),
    similarityPassed: similarityOk,
    similarityMin: similarities.length ? Math.min(...similarities) : 0,
    similarityMean: similarities.length ? Math.round((similarities.reduce((a, b) => a + b, 0) / similarities.length) * 1000) / 1000 : 0,
    judged: judged.length,
    judgePassed,
    judgePct,
    segmentsSplit: segments.filter((s) => s.split).length,
    utterancesMerged: reports.reduce((n, r) => n + r.merges, 0),
    strayRows: reports.reduce((n, r) => n + r.strayRows, 0),
    silenceRows: silence.reduce((n, r) => n + r.rows.length, 0),
    silenceUtterancesSent: silence.reduce((n, r) => n + r.calls.length, 0),
    dialoguesCorrect: dialogues.filter((r) => r.rowCountOk && r.orderOk).length,
    dialogues: dialogues.length,
    speechLocaleCorrect: reports.every((r) => r.spokenOk),
    ...Object.fromEntries(Object.entries(checks).map(([k, v]) => [`check_${k}`, v])),
  };
  const summary =
    `${languageOk}/${segments.length} segments in the right language; ` +
    `${similarityOk}/${segments.length} transcripts at similarity >= ${SIMILARITY_BAR} (min ${metrics.similarityMin}); ` +
    `translation judged ${judgePct}% (${judgePassed}/${segments.length}, bar ${JUDGE_BAR_PCT}%); ` +
    `silence rows ${metrics.silenceRows}; dialogues ${metrics.dialoguesCorrect}/${dialogues.length} exact; ` +
    `${metrics.segmentsSplit} segments split, ${metrics.utterancesMerged} merges.`;
  return { status: ok ? 'PASS' : 'FAIL', summary, metrics, failures };
}

// ---------- The whole test, with injectable parts ----------

export interface EvaluateDeps {
  /** The service to use for a fixture. */
  serviceFor(fixture: AudioFixture, samples: Int16Array): GeminiService;
  judge: JudgeFn;
  models: ModelConfig;
  samplesOf(fixture: AudioFixture): Int16Array;
  engineOptions?: StandardEngineOptions;
  log?(message: string): void;
}

export async function evaluate(fixtures: AudioFixture[], deps: EvaluateDeps): Promise<FixtureReport[]> {
  const reports: FixtureReport[] = [];
  for (const fixture of fixtures) {
    const samples = deps.samplesOf(fixture);
    const run = await driveFixture(samples, deps.serviceFor(fixture, samples), deps.models, deps.engineOptions);
    const report = checkFixture(fixture, run);
    await judgeFixture(report, deps.judge);
    deps.log?.(
      `${fixture.id}: ${run.calls.length} utterance(s), ${run.rows.length} row(s)` +
        (report.failures.length ? `, ${report.failures.length} failure(s)` : ''),
    );
    reports.push(report);
  }
  return reports;
}

function evidenceOf(report: FixtureReport) {
  return {
    id: report.id,
    kind: report.kind,
    segments: report.segments,
    utterances: report.calls,
    rows: report.rows.map(({ sourceLanguage, targetLanguage, original, translation }) => ({
      sourceLanguage,
      targetLanguage,
      original,
      translation,
    })),
    strayRows: report.strayRows,
    merges: report.merges,
    rowCountOk: report.rowCountOk,
    orderOk: report.orderOk,
    notices: report.notices,
    errors: report.errors,
    failures: report.failures,
  };
}

export async function run(ctx: AtContext): Promise<AtResult> {
  const startedAt = Date.now();
  const manifest = loadAudioManifest();
  let service: GeminiService;
  let models: ModelConfig;
  try {
    service = ctx.gemini();
    models = ctx.models();
  } catch (error) {
    // NoKeyError and QuotaExhaustedError are handled by the verify script.
    if (error instanceof Error && (error.name === 'NoKeyError' || error.name === 'QuotaExhaustedError')) throw error;
    const reason = `The Gemini service could not be created: ${error instanceof Error ? error.message : String(error)}`;
    return makeResult({ id: ID, title: TITLE, startedAt, status: 'NOT RUN', summary: reason, notRunReason: reason });
  }

  const reports = await evaluate(manifest.fixtures, {
    serviceFor: () => service,
    judge: (payload) => ctx.judge('translation', payload),
    models,
    samplesOf: (fixture) => wavSamples(readFixture(`audio/${fixture.file}`)),
    log: (message) => ctx.log(message),
  });

  const evidence = reports.map((report) => ctx.writeEvidence(`fixtures/${report.id}.json`, evidenceOf(report)));
  const result = summarise(reports);
  evidence.unshift(
    ctx.writeEvidence('summary.json', {
      status: result.status,
      summary: result.summary,
      metrics: result.metrics,
      failures: result.failures,
    }),
  );
  return makeResult({
    id: ID,
    title: TITLE,
    startedAt,
    status: result.status,
    summary: result.summary,
    metrics: result.metrics,
    failures: result.failures,
    evidence,
  });
}
