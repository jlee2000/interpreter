import type { ReadResult } from '../../src/contracts';
import { GeminiError } from '../../src/contracts';
import { DEFAULT_PARTNER, HOME_LANGUAGE, partnerByCode } from '../../src/config/languages';
import { characterAccuracy, loadJson, makeResult, pct, similarity, type AtContext } from '../lib/at';
import type { JudgeVerdict } from '../lib/judge';
import type { AtFailure, AtResult, PastedThreadFixture, TextMessageFixture } from '../lib/types';

/**
 * AT-1: text, partner language to English. Each of the 20 messages in at1-messages.json goes
 * through `readText`, and the English is judged with the `translation` rubric (pass bar 90%).
 * Exact checks: the returned originals, joined, match the input (similarity >= 0.95), and for
 * both pasted threads the message count, the order (characterAccuracy >= 0.95) and every speaker.
 * Calls run one after another; responses come from the cache when the request is unchanged.
 */

const ID = 'AT-1';
const TITLE = 'Text, partner language to English';
const JUDGE_BAR = 90;
const ORIGINAL_BAR = 0.95;
const ORDER_BAR = 0.95;

const round = (value: number, places = 3): number => Math.round(value * 10 ** places) / 10 ** places;

function describe(error: unknown): string {
  if (error instanceof GeminiError) return `GeminiError(${error.kind}): ${error.message}`;
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** Service errors become per-item failures; anything else (quota, no key) ends the run. */
async function attempt<T>(work: () => Promise<T>): Promise<{ value?: T; error?: string; ms: number }> {
  const started = Date.now();
  try {
    return { value: await work(), ms: Date.now() - started };
  } catch (error) {
    if (!(error instanceof GeminiError)) throw error;
    return { error: describe(error), ms: Date.now() - started };
  }
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** Which fixtures to grade. The held-out set (tests/at/at1-heldout.ts) reuses every check below. */
export interface MessageSet {
  id: string;
  title: string;
  /** Path from the project root to a `TextMessageFixture[]` file. */
  messages: string;
  /** Path to a `PastedThreadFixture[]` file, or null to skip the thread checks. */
  threads: string | null;
}

const DEFAULT_SET: MessageSet = {
  id: ID,
  title: TITLE,
  messages: 'tests/fixtures/text/at1-messages.json',
  threads: 'tests/fixtures/text/pasted-thread.json',
};

export const run = (ctx: AtContext): Promise<AtResult> => runSet(ctx, DEFAULT_SET);

export async function runSet(ctx: AtContext, set: MessageSet): Promise<AtResult> {
  const startedAt = Date.now();
  const partner = partnerByCode(DEFAULT_PARTNER);
  const gemini = ctx.gemini();
  const items = loadJson<TextMessageFixture[]>(set.messages);
  const threads = set.threads ? loadJson<PastedThreadFixture[]>(set.threads) : [];

  const failures: AtFailure[] = [];
  const latencies: number[] = [];
  let judgedPassed = 0;
  let exactChecks = 0;
  let exactPassed = 0;
  const exact = (ok: boolean, failure: AtFailure): void => {
    exactChecks += 1;
    if (ok) exactPassed += 1;
    else failures.push(failure);
  };

  // ---------- The 20 messages: judged translation, plus the originals check ----------
  const itemEvidence: unknown[] = [];
  for (const item of items) {
    ctx.log(`readText ${item.id}`);
    const read = await attempt<ReadResult>(() => gemini.readText(item.text, { partner }));
    latencies.push(read.ms);
    if (!read.value) {
      failures.push({ input: item.id, expected: 'a ReadResult', actual: read.error ?? 'no result', reason: 'service error' });
      exact(false, { input: `${item.id} (originals)`, expected: 'originals returned', actual: read.error ?? '' });
      itemEvidence.push({ id: item.id, input: item.text, error: read.error, latencyMs: read.ms });
      continue;
    }
    const english = read.value.messages.map((message) => message.english).join(' ');
    const originals = read.value.messages.map((message) => message.original).join('');
    const originalSimilarity = similarity(originals, item.text);
    exact(originalSimilarity >= ORIGINAL_BAR, {
      input: `${item.id} (originals)`,
      expected: `joined originals match the input (similarity >= ${ORIGINAL_BAR}): ${item.text}`,
      actual: `${originals} (similarity ${round(originalSimilarity)})`,
    });

    const verdict: JudgeVerdict = await ctx.judge('translation', {
      sourceLanguage: partner.code,
      targetLanguage: HOME_LANGUAGE.code,
      source: item.text,
      reference: item.referenceEnglish,
      candidate: english,
      ...(item.mustConvey ? { mustConvey: item.mustConvey } : {}),
    });
    if (verdict.pass) judgedPassed += 1;
    else failures.push({ input: item.id, expected: item.referenceEnglish, actual: english, reason: verdict.reason });

    itemEvidence.push({
      id: item.id,
      features: item.features,
      input: item.text,
      reference: item.referenceEnglish,
      mustConvey: item.mustConvey,
      output: read.value,
      candidate: english,
      checks: { originalSimilarity: round(originalSimilarity), originalsOk: originalSimilarity >= ORIGINAL_BAR },
      verdict: { pass: verdict.pass, reason: verdict.reason },
      latencyMs: read.ms,
    });
  }

  // ---------- The pasted threads: count, order and speaker of every message ----------
  const threadEvidence: unknown[] = [];
  for (const thread of threads) {
    ctx.log(`readText ${thread.id}`);
    const read = await attempt<ReadResult>(() => gemini.readText(thread.pasted, { partner }));
    latencies.push(read.ms);
    const got = read.value?.messages ?? [];
    exact(got.length === thread.messages.length, {
      input: `${thread.id} (count)`,
      expected: `${thread.messages.length} messages`,
      actual: read.value ? `${got.length} messages` : (read.error ?? 'no result'),
    });
    const checks = thread.messages.map((expected, index) => {
      const actual = got[index];
      const accuracy = actual ? characterAccuracy(actual.original, expected.text) : 0;
      exact(accuracy >= ORDER_BAR, {
        input: `${thread.id} message ${index + 1} (order)`,
        expected: expected.text,
        actual: actual ? `${actual.original} (accuracy ${round(accuracy)})` : 'missing',
      });
      exact(actual?.speaker === expected.speaker, {
        input: `${thread.id} message ${index + 1} (speaker)`,
        expected: expected.speaker,
        actual: actual?.speaker ?? 'missing',
      });
      return {
        index: index + 1,
        expected,
        actual: actual ?? null,
        accuracy: round(accuracy),
        orderOk: accuracy >= ORDER_BAR,
        speakerOk: actual?.speaker === expected.speaker,
      };
    });
    threadEvidence.push({
      id: thread.id,
      input: thread.pasted,
      output: read.value ?? null,
      error: read.error,
      countOk: got.length === thread.messages.length,
      checks,
      latencyMs: read.ms,
    });
  }

  const judgedPct = pct(judgedPassed, items.length);
  const realLatencies = latencies.filter((ms) => ms > 50);
  const evidence = [
    ctx.writeEvidence('messages.json', itemEvidence),
    ctx.writeEvidence('threads.json', threadEvidence),
  ];
  const ok = judgedPct >= JUDGE_BAR && exactPassed === exactChecks;
  return makeResult({
    id: set.id,
    title: set.title,
    startedAt,
    status: ok ? 'PASS' : 'FAIL',
    summary:
      `Judge passed ${judgedPassed} of ${items.length} translations (${judgedPct}%, bar ${JUDGE_BAR}%). ` +
      `Exact checks ${exactPassed} of ${exactChecks} passed (originals, thread count, order and speakers).`,
    metrics: {
      items: items.length,
      judgedPassed,
      judgedPct,
      exactChecks,
      exactPassed,
      threads: threads.length,
      medianLatencyMs: realLatencies.length ? median(realLatencies) : 'cached',
    },
    failures,
    evidence,
  });
}
