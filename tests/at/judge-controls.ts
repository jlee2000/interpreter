import { DEFAULT_PARTNER, HOME_LANGUAGE, partnerByCode } from '../../src/config/languages';
import type { Register } from '../../src/contracts';
import { loadJson, makeResult, pct, type AtContext } from '../lib/at';
import type { Rubric } from '../lib/judge';
import type { AtFailure, AtResult, TextMessageFixture } from '../lib/types';

/**
 * AT-J: controls for the judge. Several acceptance tests rest on a judge model's verdict, so
 * this checks that the judge can tell right from wrong: it is given answers whose correctness
 * is known in advance and must fail the wrong ones and pass the right ones.
 *
 * Cases: hand-written ones in tests/fixtures/text/judge-controls.json (each wrong answer has
 * one clear defect), plus two automatic sets built from the AT-1 fixtures: each reference
 * translation as its own candidate (must pass) and each reference paired with a different
 * message (must fail).
 *
 * Bars: at least 95% of wrong answers rejected, at least 90% of right answers accepted.
 */

const ID = 'AT-J';
const TITLE = 'Judge controls';
const REJECT_BAR = 95;
const ACCEPT_BAR = 90;

interface ControlFile {
  translation: Array<{ id: string; at1: string; candidate: string; expect: boolean; defect: string }>;
  backTranslation: Array<{ id: string; original: string; backTranslation: string; register: Register; expect: boolean; defect: string }>;
  register: Array<{ id: string; register: Register; text: string; expect: boolean }>;
}

interface Case {
  id: string;
  rubric: Rubric;
  payload: Record<string, unknown>;
  expect: boolean;
  defect?: string;
}

export async function run(ctx: AtContext): Promise<AtResult> {
  const startedAt = Date.now();
  const partner = partnerByCode(DEFAULT_PARTNER);
  const controls = loadJson<ControlFile>('tests/fixtures/text/judge-controls.json');
  const messages = loadJson<TextMessageFixture[]>('tests/fixtures/text/at1-messages.json');
  const byId = new Map(messages.map((message) => [message.id, message]));

  const cases: Case[] = [];
  const translationPayload = (message: TextMessageFixture, candidate: string) => ({
    sourceLanguage: partner.code,
    targetLanguage: HOME_LANGUAGE.code,
    source: message.text,
    reference: message.referenceEnglish,
    candidate,
    ...(message.mustConvey ? { mustConvey: message.mustConvey } : {}),
  });

  for (const control of controls.translation) {
    const message = byId.get(control.at1);
    if (!message) throw new Error(`judge-controls.json names an unknown AT-1 item: ${control.at1}`);
    cases.push({
      id: control.id,
      rubric: 'translation',
      payload: translationPayload(message, control.candidate),
      expect: control.expect,
      defect: control.defect,
    });
  }
  messages.forEach((message, index) => {
    cases.push({
      id: `t-auto-reference-${message.id}`,
      rubric: 'translation',
      payload: translationPayload(message, message.referenceEnglish),
      expect: true,
      defect: 'none: the reference itself',
    });
    // Seven places on is far enough that no neighbouring message says something similar.
    const other = messages[(index + 7) % messages.length];
    if (other) {
      cases.push({
        id: `t-auto-mismatch-${message.id}`,
        rubric: 'translation',
        payload: translationPayload(message, other.referenceEnglish),
        expect: false,
        defect: `the translation of a different message (${other.id})`,
      });
    }
  });
  for (const control of controls.backTranslation) {
    cases.push({
      id: control.id,
      rubric: 'back-translation',
      payload: { original: control.original, backTranslation: control.backTranslation, register: control.register },
      expect: control.expect,
      defect: control.defect,
    });
  }
  for (const control of controls.register) {
    cases.push({
      id: control.id,
      rubric: 'register',
      payload: {
        language: partner.code,
        languageName: partner.name,
        register: control.register,
        registerDefinition: partner.registers[control.register],
        text: control.text,
      },
      expect: control.expect,
    });
  }

  const failures: AtFailure[] = [];
  const records: unknown[] = [];
  let wrongTotal = 0;
  let wrongRejected = 0;
  let rightTotal = 0;
  let rightAccepted = 0;
  const perRubric: Record<string, { cases: number; asExpected: number }> = {};

  for (const item of cases) {
    const verdict = await ctx.judge(item.rubric, item.payload);
    const asExpected = verdict.pass === item.expect;
    const bucket = (perRubric[item.rubric] ??= { cases: 0, asExpected: 0 });
    bucket.cases += 1;
    if (asExpected) bucket.asExpected += 1;
    if (item.expect) {
      rightTotal += 1;
      if (verdict.pass) rightAccepted += 1;
    } else {
      wrongTotal += 1;
      if (!verdict.pass) wrongRejected += 1;
    }
    records.push({ id: item.id, rubric: item.rubric, expect: item.expect, defect: item.defect, pass: verdict.pass, reason: verdict.reason, asExpected, payload: item.payload });
    if (!asExpected) {
      failures.push({
        input: `${item.id} (${item.rubric})`,
        expected: item.expect ? 'judge passes a correct answer' : `judge fails a wrong answer (${item.defect ?? 'out of register'})`,
        actual: `judge said ${verdict.pass ? 'pass' : 'fail'}`,
        reason: verdict.reason,
      });
    }
  }

  const rejectRate = pct(wrongRejected, wrongTotal);
  const acceptRate = pct(rightAccepted, rightTotal);
  const ok = rejectRate >= REJECT_BAR && acceptRate >= ACCEPT_BAR;
  const evidence = [ctx.writeEvidence('controls.json', records)];
  const rubricSummary = Object.entries(perRubric)
    .map(([rubric, counts]) => `${rubric} ${counts.asExpected}/${counts.cases}`)
    .join(', ');

  return makeResult({
    id: ID,
    title: TITLE,
    startedAt,
    status: ok ? 'PASS' : 'FAIL',
    summary: `The judge rejected ${wrongRejected} of ${wrongTotal} wrong answers (${rejectRate}%, bar ${REJECT_BAR}%) and accepted ${rightAccepted} of ${rightTotal} right answers (${acceptRate}%, bar ${ACCEPT_BAR}%). As expected by rubric: ${rubricSummary}.`,
    metrics: { cases: cases.length, wrongTotal, wrongRejected, rejectRate, rightTotal, rightAccepted, acceptRate },
    failures,
    evidence,
  });
}
