import type { ImageInput, ReadResult, ThreadMessage } from '../../src/contracts';
import { GeminiError } from '../../src/contracts';
import { DEFAULT_PARTNER, HOME_LANGUAGE, partnerByCode } from '../../src/config/languages';
import { characterAccuracy, loadScreenManifest, makeResult, pct, readFixture, type AtContext } from '../lib/at';
import type { AtFailure, AtResult, ScreenFixture, ScreenMessage } from '../lib/types';

/**
 * AT-2: screenshot reading. Each screenshot in the manifest goes through `readScreenshots` alone.
 * Exact checks: message count, order and side of every message, and character accuracy of every
 * original (bar: character-weighted aggregate >= 0.95). Translations are judged with the
 * `translation` rubric against `referenceEnglish` (bar: 90% of all fixture messages).
 * One more check sends two screenshots together and expects both conversations, in order.
 */

const ID = 'AT-2';
const TITLE = 'Screenshot reading';
const ACCURACY_BAR = 0.95;
const JUDGE_BAR = 90;
/** Below this a returned message is not taken to be the expected one. */
const MATCH_FLOOR = 0.5;
const PAIR = ['light-01-dinner-plans', 'dark-02-running-late'];

const round = (value: number, places = 3): number => Math.round(value * 10 ** places) / 10 ** places;
const weight = (text: string): number => Math.max(1, Array.from(text.normalize('NFKC').replace(/\s+/g, '')).length);

function describe(error: unknown): string {
  if (error instanceof GeminiError) return `GeminiError(${error.kind}): ${error.message}`;
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

function image(fixture: ScreenFixture): ImageInput {
  return { mimeType: 'image/png', data: Buffer.from(readFixture(`screens/${fixture.file}`)).toString('base64') };
}

async function read(
  ctx: AtContext,
  images: ImageInput[],
): Promise<{ value?: ReadResult; error?: string; ms: number }> {
  const partner = partnerByCode(DEFAULT_PARTNER);
  const started = Date.now();
  try {
    return { value: await ctx.gemini().readScreenshots(images, { partner }), ms: Date.now() - started };
  } catch (error) {
    if (!(error instanceof GeminiError)) throw error;
    return { error: describe(error), ms: Date.now() - started };
  }
}

interface Pair {
  expected: number;
  got: number;
  accuracy: number;
}

/**
 * Order-preserving alignment of returned messages to expected ones (weighted LCS on character
 * accuracy). A message returned out of order, or one that was never returned, stays unmatched.
 */
export function align(got: readonly ThreadMessage[], expected: readonly ScreenMessage[]): Pair[] {
  const n = expected.length;
  const m = got.length;
  const acc = expected.map((e) => got.map((g) => characterAccuracy(g.original, e.text)));
  const score: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const a = acc[i - 1]?.[j - 1] ?? 0;
      const diagonal = a >= MATCH_FLOOR ? (score[i - 1]?.[j - 1] ?? 0) + a : -Infinity;
      score[i]![j] = Math.max(score[i - 1]?.[j] ?? 0, score[i]?.[j - 1] ?? 0, diagonal);
    }
  }
  const pairs: Pair[] = [];
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const a = acc[i - 1]?.[j - 1] ?? 0;
    const here = score[i]?.[j] ?? 0;
    if (a >= MATCH_FLOOR && here === (score[i - 1]?.[j - 1] ?? 0) + a) {
      pairs.unshift({ expected: i - 1, got: j - 1, accuracy: a });
      i -= 1;
      j -= 1;
    } else if (here === (score[i - 1]?.[j] ?? 0)) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  return pairs;
}

interface Checked {
  countOk: boolean;
  missing: number[];
  extra: number[];
  sideErrors: number[];
  /** Per expected message: accuracy (0 when not found) and its weight. */
  accuracy: Array<{ value: number; weight: number }>;
  pairs: Pair[];
}

function check(
  label: string,
  got: readonly ThreadMessage[],
  expected: readonly ScreenMessage[],
  failures: AtFailure[],
): Checked {
  const pairs = align(got, expected);
  const byExpected = new Map(pairs.map((pair) => [pair.expected, pair]));
  const matchedGot = new Set(pairs.map((pair) => pair.got));
  const missing = expected.map((_, index) => index).filter((index) => !byExpected.has(index));
  const extra = got.map((_, index) => index).filter((index) => !matchedGot.has(index));
  const sideErrors: number[] = [];
  const accuracy = expected.map((message, index) => {
    const pair = byExpected.get(index);
    if (pair && got[pair.got]?.speaker !== message.side) sideErrors.push(index);
    return { value: pair?.accuracy ?? 0, weight: weight(message.text) };
  });

  const countOk = got.length === expected.length;
  if (!countOk) {
    failures.push({ input: `${label} (count)`, expected: `${expected.length} messages`, actual: `${got.length} messages` });
  }
  for (const index of missing) {
    failures.push({
      input: `${label} message ${index + 1} (found in order)`,
      expected: expected[index]?.text ?? '',
      actual: 'not found in order',
    });
  }
  for (const index of extra) {
    failures.push({
      input: `${label} returned message ${index + 1} (extra)`,
      expected: 'no extra message',
      actual: got[index]?.original ?? '',
    });
  }
  for (const index of sideErrors) {
    const pair = byExpected.get(index);
    failures.push({
      input: `${label} message ${index + 1} (side)`,
      expected: expected[index]?.side ?? '',
      actual: pair ? (got[pair.got]?.speaker ?? '') : '',
    });
  }
  for (const pair of pairs) {
    if (pair.accuracy >= ACCURACY_BAR) continue;
    failures.push({
      input: `${label} message ${pair.expected + 1} (character accuracy)`,
      expected: expected[pair.expected]?.text ?? '',
      actual: got[pair.got]?.original ?? '',
      reason: `accuracy ${round(pair.accuracy)} is under ${ACCURACY_BAR} (the bar applies to the aggregate)`,
    });
  }
  return { countOk, missing, extra, sideErrors, accuracy, pairs };
}

const aggregate = (items: Array<{ value: number; weight: number }>): number => {
  const total = items.reduce((sum, item) => sum + item.weight, 0);
  return total === 0 ? 1 : items.reduce((sum, item) => sum + item.value * item.weight, 0) / total;
};

export async function run(ctx: AtContext): Promise<AtResult> {
  const startedAt = Date.now();
  const partner = partnerByCode(DEFAULT_PARTNER);
  const manifest = loadScreenManifest();
  const failures: AtFailure[] = [];
  const evidence: string[] = [];
  const allAccuracy: Array<{ value: number; weight: number }> = [];
  const latencies: number[] = [];
  let messagesTotal = 0;
  let judgedPassed = 0;
  let fixturesExact = 0;

  for (const fixture of manifest.fixtures) {
    ctx.log(`readScreenshots ${fixture.id}`);
    const result = await read(ctx, [image(fixture)]);
    latencies.push(result.ms);
    if (result.error) failures.push({ input: fixture.id, expected: 'a ReadResult', actual: result.error });
    const got = result.value?.messages ?? [];
    const checked = check(fixture.id, got, fixture.messages, failures);
    allAccuracy.push(...checked.accuracy);
    messagesTotal += fixture.messages.length;
    const exactOk = checked.countOk && checked.missing.length === 0 && checked.extra.length === 0 && checked.sideErrors.length === 0;
    if (exactOk) fixturesExact += 1;

    const byExpected = new Map(checked.pairs.map((pair) => [pair.expected, pair]));
    const messages = [];
    for (const [index, expected] of fixture.messages.entries()) {
      const pair = byExpected.get(index);
      const actual = pair ? got[pair.got] : undefined;
      let verdict: { pass: boolean; reason: string };
      if (!actual) {
        verdict = { pass: false, reason: 'message not found, so not judged' };
      } else {
        const sourceIsHome = expected.text === expected.referenceEnglish;
        verdict = await ctx.judge('translation', {
          sourceLanguage: sourceIsHome ? HOME_LANGUAGE.code : partner.code,
          targetLanguage: HOME_LANGUAGE.code,
          source: expected.text,
          reference: expected.referenceEnglish,
          candidate: actual.english,
        });
      }
      if (verdict.pass) judgedPassed += 1;
      else {
        failures.push({
          input: `${fixture.id} message ${index + 1} (translation)`,
          expected: expected.referenceEnglish,
          actual: actual?.english ?? 'not found',
          reason: verdict.reason,
        });
      }
      messages.push({
        index: index + 1,
        expected,
        actual: actual ?? null,
        accuracy: round(pair?.accuracy ?? 0),
        sideOk: actual ? actual.speaker === expected.side : false,
        verdict,
      });
    }
    evidence.push(
      ctx.writeEvidence(`${fixture.id}.json`, {
        id: fixture.id,
        file: `tests/fixtures/screens/${fixture.file}`,
        theme: fixture.theme,
        features: fixture.features,
        output: result.value ?? null,
        error: result.error,
        latencyMs: result.ms,
        checks: {
          countOk: checked.countOk,
          expectedCount: fixture.messages.length,
          returnedCount: got.length,
          missing: checked.missing.map((i) => i + 1),
          extra: checked.extra.map((i) => i + 1),
          sideErrors: checked.sideErrors.map((i) => i + 1),
          aggregateAccuracy: round(aggregate(checked.accuracy)),
          exactOk,
        },
        messages,
      }),
    );
  }

  // ---------- Two screenshots in one request ----------
  const pairFixtures = PAIR.map((id) => manifest.fixtures.find((fixture) => fixture.id === id)).filter(
    (fixture): fixture is ScreenFixture => !!fixture,
  );
  ctx.log(`readScreenshots ${PAIR.join(' + ')}`);
  const pairResult = await read(ctx, pairFixtures.map(image));
  latencies.push(pairResult.ms);
  const pairExpected = pairFixtures.flatMap((fixture) => fixture.messages);
  const pairFailures: AtFailure[] = [];
  if (pairResult.error) pairFailures.push({ input: 'pair', expected: 'a ReadResult', actual: pairResult.error });
  const pairChecked = check(`pair ${PAIR.join('+')}`, pairResult.value?.messages ?? [], pairExpected, pairFailures);
  const pairAccuracy = aggregate(pairChecked.accuracy);
  const pairOk =
    pairFixtures.length === PAIR.length &&
    !pairResult.error &&
    pairChecked.countOk &&
    pairChecked.missing.length === 0 &&
    pairChecked.extra.length === 0 &&
    pairChecked.sideErrors.length === 0 &&
    pairAccuracy >= ACCURACY_BAR;
  failures.push(...pairFailures);
  evidence.push(
    ctx.writeEvidence('pair.json', {
      fixtures: PAIR,
      output: pairResult.value ?? null,
      error: pairResult.error,
      latencyMs: pairResult.ms,
      checks: {
        countOk: pairChecked.countOk,
        expectedCount: pairExpected.length,
        returnedCount: pairResult.value?.messages.length ?? 0,
        missing: pairChecked.missing.map((i) => i + 1),
        extra: pairChecked.extra.map((i) => i + 1),
        sideErrors: pairChecked.sideErrors.map((i) => i + 1),
        aggregateAccuracy: round(pairAccuracy),
        ok: pairOk,
      },
    }),
  );

  // ---------- Totals ----------
  const accuracy = aggregate(allAccuracy);
  const meanAccuracy = allAccuracy.reduce((sum, item) => sum + item.value, 0) / Math.max(1, allAccuracy.length);
  const minAccuracy = allAccuracy.reduce((low, item) => Math.min(low, item.value), 1);
  const under = allAccuracy.filter((item) => item.value < ACCURACY_BAR).length;
  const judgedPct = pct(judgedPassed, messagesTotal);
  const fixtures = manifest.fixtures.length;
  const realLatencies = latencies.filter((ms) => ms > 50).sort((a, b) => a - b);
  const ok = fixturesExact === fixtures && accuracy >= ACCURACY_BAR && judgedPct >= JUDGE_BAR && pairOk;

  return makeResult({
    id: ID,
    title: TITLE,
    startedAt,
    status: ok ? 'PASS' : 'FAIL',
    summary:
      `${fixturesExact} of ${fixtures} screenshots had every message found, in order, on the correct side. ` +
      `Character accuracy ${round(accuracy * 100, 1)}% aggregate (bar ${ACCURACY_BAR * 100}%), min ${round(minAccuracy, 3)}, ` +
      `${under} of ${messagesTotal} messages under ${ACCURACY_BAR}. Translations judged ${judgedPassed} of ${messagesTotal} ` +
      `(${judgedPct}%, bar ${JUDGE_BAR}%). Two screenshots together: ${pairOk ? 'pass' : 'fail'}.`,
    metrics: {
      fixtures,
      fixturesExact,
      messages: messagesTotal,
      aggregateAccuracy: round(accuracy, 4),
      meanAccuracy: round(meanAccuracy, 4),
      minAccuracy: round(minAccuracy, 4),
      messagesUnderBar: under,
      judgedPassed,
      judgedPct,
      pairOk,
      medianLatencyMs: realLatencies.length ? (realLatencies[Math.floor(realLatencies.length / 2)] ?? 0) : 'cached',
    },
    failures,
    evidence,
  });
}
