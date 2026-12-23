import { existsSync, readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import { makeResult, runCommand, tail, VERIFICATION_DIR, type AtContext } from '../lib/at';
import { ROOT, scrubFile } from '../lib/env';
import type { AtFailure, AtResult } from '../lib/types';

/**
 * AT-6: half-duplex. The proofs are Vitest tests under tests/at6/, one file per engine
 * plus the gate itself. They must show that no microphone audio is sent during playback
 * or its tail, and that feeding the app its own output does not start a loop.
 */

const ID = 'AT-6';
const TITLE = 'Half-duplex';
/** Each of these must have at least one passing test file. */
const REQUIRED_FILES = ['standard', 'live'];

interface VitestAssertion {
  fullName: string;
  status: string;
  failureMessages?: string[];
}
interface VitestFile {
  name: string;
  status: string;
  message?: string;
  assertionResults: VitestAssertion[];
}
interface VitestReport {
  numTotalTests: number;
  numPassedTests: number;
  numFailedTests: number;
  numPendingTests: number;
  testResults: VitestFile[];
}

export async function run(ctx: AtContext): Promise<AtResult> {
  const startedAt = Date.now();
  const jsonFile = resolve(VERIFICATION_DIR, 'at6', 'vitest.json');
  ctx.log('npx vitest run tests/at6');
  const command = await runCommand(
    'npx',
    ['vitest', 'run', 'tests/at6', '--reporter=default', '--reporter=json', `--outputFile.json=${jsonFile}`],
    { timeoutMs: 10 * 60_000 },
  );
  const evidence = [ctx.writeEvidence('vitest.log', command.output)];

  if (!existsSync(jsonFile)) {
    return makeResult({
      id: ID,
      title: TITLE,
      startedAt,
      status: 'FAIL',
      summary: `Vitest produced no report (exit ${command.code}).`,
      failures: [{ input: 'tests/at6', expected: 'a JSON report', actual: tail(command.output, 15) }],
      evidence,
    });
  }
  evidence.push(relative(ROOT, jsonFile));

  const report = JSON.parse(readFileSync(jsonFile, 'utf8')) as VitestReport;
  scrubFile(jsonFile); // the reporter writes absolute paths
  const failures: AtFailure[] = [];
  for (const file of report.testResults) {
    if (file.status !== 'passed' && file.assertionResults.length === 0) {
      failures.push({ input: relative(ROOT, file.name), expected: 'file runs', actual: file.message ?? file.status });
    }
    for (const assertion of file.assertionResults) {
      if (assertion.status === 'passed') continue;
      failures.push({
        input: assertion.fullName,
        expected: 'pass',
        actual: assertion.status,
        reason: (assertion.failureMessages ?? []).join('\n').slice(0, 600),
      });
    }
  }
  for (const required of REQUIRED_FILES) {
    const found = report.testResults.some(
      (file) => relative(ROOT, file.name).includes(required) && file.assertionResults.some((a) => a.status === 'passed'),
    );
    if (!found) {
      failures.push({
        input: `tests/at6/*${required}*`,
        expected: `a passing half-duplex proof for the ${required} engine`,
        actual: 'no such test file ran',
      });
    }
  }

  const ok = failures.length === 0 && command.code === 0 && report.numPassedTests > 0;
  return makeResult({
    id: ID,
    title: TITLE,
    startedAt,
    status: ok ? 'PASS' : 'FAIL',
    summary: `${report.numPassedTests} of ${report.numTotalTests} half-duplex proofs passed across ${report.testResults.length} files.`,
    metrics: {
      tests: report.numTotalTests,
      passed: report.numPassedTests,
      failed: report.numFailedTests,
      skipped: report.numPendingTests,
      files: report.testResults.length,
    },
    failures,
    evidence,
  });
}
