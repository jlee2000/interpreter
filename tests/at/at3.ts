import type { GeminiTransport, GenerateRequest, Register } from '../../src/contracts';
import { GeminiError } from '../../src/contracts';
import { DEFAULT_PARTNER, partnerByCode } from '../../src/config/languages';
import { createGeminiService } from '../../src/gemini';
import { loadJson, makeResult, pct, type AtContext } from '../lib/at';
import type { AtFailure, AtResult, ReplyFixture } from '../lib/types';

/**
 * AT-3: replies. The 15 English inputs in at3-replies.json, each in the 3 registers (45 replies).
 * Each reply goes through `writeReply`, then `backTranslate` called with the reply text only.
 * The runner captures the back-translation request and asserts it holds no trace of the English.
 * Judged: the back-translation with `back-translation` (bar 90% equivalent over 45), and the reply
 * with `register` (bar 90% register-correct over 45).
 */

const ID = 'AT-3';
const TITLE = 'Replies in three registers';
const BAR = 90;
const REGISTERS: Register[] = ['casual', 'polite', 'formal'];

function describe(error: unknown): string {
  if (error instanceof GeminiError) return `GeminiError(${error.kind}): ${error.message}`;
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

/** Records every request, then hands it to the cached transport unchanged (same cache key). */
function spy(inner: GeminiTransport): GeminiTransport & { requests: GenerateRequest[] } {
  const requests: GenerateRequest[] = [];
  return {
    requests,
    generate(request, signal) {
      requests.push(request);
      return inner.generate(request, signal);
    },
  };
}

/** Word sequences of the English input that would betray it if they appeared in the request. */
function traces(english: string): string[] {
  const words = english.toLowerCase().match(/[a-z0-9']+/g) ?? [];
  const found = [english.toLowerCase().trim()];
  for (let i = 0; i + 3 <= words.length; i++) found.push(words.slice(i, i + 3).join(' '));
  return found;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

/** Which fixtures to grade. The held-out set (tests/at/at3-heldout.ts) reuses every check below. */
export interface ReplySet {
  id: string;
  title: string;
  /** Path from the project root to a `ReplyFixture[]` file. */
  inputs: string;
}

const DEFAULT_SET: ReplySet = { id: ID, title: TITLE, inputs: 'tests/fixtures/text/at3-replies.json' };

export const run = (ctx: AtContext): Promise<AtResult> => runSet(ctx, DEFAULT_SET);

export async function runSet(ctx: AtContext, set: ReplySet): Promise<AtResult> {
  const startedAt = Date.now();
  const partner = partnerByCode(DEFAULT_PARTNER);
  const inputs = loadJson<ReplyFixture[]>(set.inputs);
  const transport = spy(ctx.transport());
  const gemini = createGeminiService(transport, ctx.models());

  const failures: AtFailure[] = [];
  const records: unknown[] = [];
  const perRegister = Object.fromEntries(
    REGISTERS.map((register) => [register, { total: 0, equivalent: 0, registerOk: 0 }]),
  ) as Record<Register, { total: number; equivalent: number; registerOk: number }>;
  const replyLatencies: number[] = [];
  const backLatencies: number[] = [];
  let independent = 0;
  const backSystems = new Set<string>();

  for (const register of REGISTERS) {
    for (const input of inputs) {
      const label = `${input.id} [${register}]`;
      ctx.log(`writeReply ${label}`);
      const stats = perRegister[register];
      stats.total += 1;

      let reply = '';
      let back = '';
      let error: string | undefined;
      let backRequest: GenerateRequest | undefined;
      try {
        let started = Date.now();
        reply = await gemini.writeReply(input.english, { partner, register });
        replyLatencies.push(Date.now() - started);
        transport.requests.length = 0;
        started = Date.now();
        // Called with the reply text and the language config only: nothing from the English input.
        back = await gemini.backTranslate(reply, { partner });
        backLatencies.push(Date.now() - started);
        backRequest = transport.requests[0];
      } catch (thrown) {
        if (!(thrown instanceof GeminiError)) throw thrown;
        error = describe(thrown);
      }

      if (error) {
        failures.push({ input: label, expected: 'a reply and a back-translation', actual: error });
        records.push({ id: input.id, register, english: input.english, reply, backTranslation: back, error });
        continue;
      }

      // The system text is built from the language configs only; it must be the same for every
      // input (checked after the loop). The user parts must hold the reply and nothing of the English.
      if (backRequest?.system !== undefined) backSystems.add(backRequest.system);
      const parts = JSON.stringify(backRequest?.parts ?? []);
      const leaked = traces(input.english).filter((trace) => parts.toLowerCase().includes(trace));
      const holdsReply = parts.includes(JSON.stringify(reply).slice(1, -1));
      const isIndependent = transport.requests.length === 1 && leaked.length === 0 && holdsReply;
      if (isIndependent) independent += 1;
      else {
        failures.push({
          input: `${label} (independence)`,
          expected: 'one back-translation request holding the reply and nothing from the English input',
          actual: `${transport.requests.length} requests; leaked: ${leaked.join(' | ') || 'none'}; holds reply: ${holdsReply}`,
        });
      }

      const equivalence = await ctx.judge('back-translation', {
        original: input.english,
        backTranslation: back,
        register,
      });
      const registerVerdict = await ctx.judge('register', {
        language: partner.code,
        languageName: partner.name,
        register,
        registerDefinition: partner.registers[register],
        text: reply,
      });
      if (equivalence.pass) stats.equivalent += 1;
      else {
        failures.push({
          input: `${label} (equivalence)`,
          expected: input.english,
          actual: `${back} [reply: ${reply}]`,
          reason: equivalence.reason,
        });
      }
      if (registerVerdict.pass) stats.registerOk += 1;
      else {
        failures.push({ input: `${label} (register)`, expected: register, actual: reply, reason: registerVerdict.reason });
      }

      records.push({
        id: input.id,
        register,
        english: input.english,
        reply,
        backTranslation: back,
        backTranslationRequest: backRequest,
        independence: { ok: isIndependent, leaked, holdsReply },
        equivalence: { pass: equivalence.pass, reason: equivalence.reason },
        register_: { pass: registerVerdict.pass, reason: registerVerdict.reason },
      });
    }
  }

  const total = REGISTERS.reduce((sum, register) => sum + perRegister[register].total, 0);
  const equivalent = REGISTERS.reduce((sum, register) => sum + perRegister[register].equivalent, 0);
  const registerOk = REGISTERS.reduce((sum, register) => sum + perRegister[register].registerOk, 0);
  const equivalentPct = pct(equivalent, total);
  const registerPct = pct(registerOk, total);
  const breakdown = REGISTERS.map(
    (register) =>
      `${register} ${perRegister[register].equivalent}/${perRegister[register].total} equivalent, ` +
      `${perRegister[register].registerOk}/${perRegister[register].total} register`,
  ).join('; ');
  const realReply = replyLatencies.filter((ms) => ms > 50);
  const realBack = backLatencies.filter((ms) => ms > 50);

  if (backSystems.size > 1) {
    failures.push({
      input: 'back-translation system text',
      expected: 'the same system text for every input (built from the language configs only)',
      actual: `${backSystems.size} different system texts`,
    });
  }
  const evidence = [ctx.writeEvidence('replies.json', records)];
  const ok = equivalentPct >= BAR && registerPct >= BAR && independent === total && backSystems.size <= 1;
  const metrics: Record<string, number | string | boolean> = {
    replies: total,
    equivalent,
    equivalentPct,
    registerCorrect: registerOk,
    registerPct,
    independentBackTranslations: independent,
    medianReplyLatencyMs: realReply.length ? median(realReply) : 'cached',
    medianBackTranslateLatencyMs: realBack.length ? median(realBack) : 'cached',
  };
  for (const register of REGISTERS) {
    metrics[`${register}EquivalentPct`] = pct(perRegister[register].equivalent, perRegister[register].total);
    metrics[`${register}RegisterPct`] = pct(perRegister[register].registerOk, perRegister[register].total);
  }
  return makeResult({
    id: set.id,
    title: set.title,
    startedAt,
    status: ok ? 'PASS' : 'FAIL',
    summary:
      `Back-translation judged equivalent ${equivalent} of ${total} (${equivalentPct}%, bar ${BAR}%). ` +
      `Register judged correct ${registerOk} of ${total} (${registerPct}%, bar ${BAR}%). ` +
      `Independent back-translations ${independent} of ${total}. By register: ${breakdown}.`,
    metrics,
    failures,
    evidence,
  });
}
