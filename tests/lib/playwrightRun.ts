import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { ROOT, scrubFile } from './env';
import { makeResult, runCommand, tail, VERIFICATION_DIR, type AtContext } from './at';
import type { AtFailure, AtResult } from './types';

interface PwResult {
  status?: string;
  error?: { message?: string };
}
interface PwTest {
  projectName?: string;
  results?: PwResult[];
}
interface PwSpec {
  title: string;
  ok: boolean;
  tests?: PwTest[];
}
interface PwSuite {
  title: string;
  specs?: PwSpec[];
  suites?: PwSuite[];
}
interface PwReport {
  suites?: PwSuite[];
  stats?: { expected?: number; unexpected?: number; skipped?: number; flaky?: number };
}

function collect(suite: PwSuite, trail: string[], out: Array<{ title: string; spec: PwSpec }>): void {
  const here = suite.title ? [...trail, suite.title] : trail;
  for (const spec of suite.specs ?? []) out.push({ title: [...here, spec.title].join(' › '), spec });
  for (const child of suite.suites ?? []) collect(child, here, out);
}

const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const stripAnsi = (text: string) => text.replace(ANSI, '');

/**
 * Run one Playwright project and turn its JSON report into an AtResult.
 * PASS needs at least `minTests` tests, none failed and none skipped.
 */
export async function runPlaywrightProject(
  ctx: AtContext,
  input: { id: string; title: string; project: string; minTests: number; env?: Record<string, string>; timeoutMs?: number },
): Promise<AtResult> {
  const startedAt = Date.now();
  const folder = input.id.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const jsonFile = resolve(VERIFICATION_DIR, folder, 'playwright.json');
  mkdirSync(dirname(jsonFile), { recursive: true });

  ctx.log(`npx playwright test --project=${input.project}`);
  const run = await runCommand('npx', ['playwright', 'test', `--project=${input.project}`], {
    env: { PW_JSON_OUTPUT: jsonFile, ...input.env },
    timeoutMs: input.timeoutMs ?? 30 * 60_000,
  });
  const logPath = ctx.writeEvidence('playwright.log', stripAnsi(run.output));
  const evidence = [logPath];

  if (!existsSync(jsonFile)) {
    return makeResult({
      id: input.id,
      title: input.title,
      startedAt,
      status: 'FAIL',
      summary: `Playwright produced no report (exit ${run.code}).`,
      failures: [{ input: `project ${input.project}`, expected: 'a JSON report', actual: tail(stripAnsi(run.output), 15) }],
      evidence,
    });
  }
  evidence.push(relative(ROOT, jsonFile));

  const report = JSON.parse(readFileSync(jsonFile, 'utf8')) as PwReport;
  scrubFile(jsonFile); // the reporter writes absolute paths
  const specs: Array<{ title: string; spec: PwSpec }> = [];
  for (const suite of report.suites ?? []) collect(suite, [], specs);

  const failures: AtFailure[] = [];
  let passed = 0;
  let skipped = 0;
  for (const { title, spec } of specs) {
    const last = spec.tests?.[0]?.results?.at(-1);
    const status = last?.status ?? 'unknown';
    if (status === 'skipped') {
      skipped += 1;
      failures.push({ input: title, expected: 'test runs', actual: 'skipped' });
    } else if (spec.ok && status === 'passed') {
      passed += 1;
    } else {
      failures.push({
        input: title,
        expected: 'pass',
        actual: status,
        reason: stripAnsi(last?.error?.message ?? '').slice(0, 600),
      });
    }
  }

  const total = specs.length;
  const ok = total >= input.minTests && failures.length === 0 && run.code === 0;
  return makeResult({
    id: input.id,
    title: input.title,
    startedAt,
    status: ok ? 'PASS' : 'FAIL',
    summary: `${passed} of ${total} browser tests passed${skipped ? `, ${skipped} skipped` : ''}${
      total < input.minTests ? ` (expected at least ${input.minTests})` : ''
    }.`,
    metrics: { tests: total, passed, failed: failures.length - skipped, skipped, exitCode: run.code },
    failures,
    evidence,
  });
}
