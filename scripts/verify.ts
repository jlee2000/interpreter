/**
 * npm run verify            run AT-1 to AT-9, write verification/results.json and results.md
 * npm run verify -- --only AT-1,AT-4    rerun some tests and merge them into the existing results
 * npm run verify:deployed   run AT-10 against the deployed site and merge it in
 * npm run verify -- --heldout   run AT-1H, AT-3H (the AT-1 and AT-3 checks on held-out fixtures) and AT-J (judge controls), and merge them in
 *
 * Tests run one after another. Real API responses are cached under tests/.cache/,
 * so a rerun with unchanged code and fixtures makes no API calls. VERIFY_FRESH=1 ignores the cache.
 * Exit code 0 only when every test that was asked for passed.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ACCEPTANCE_TESTS, DEPLOYED_TEST, HELDOUT_TESTS, type AtEntry } from '../tests/at/index';
import { createContext, makeResult, VERIFICATION_DIR, type AtRunner } from '../tests/lib/at';
import { scrub } from '../tests/lib/env';
import { NoKeyError, QuotaExhaustedError } from '../tests/lib/nodeGemini';
import type { AtResult } from '../tests/lib/types';
import { summariseUsage } from '../tests/lib/usage';

interface ResultsFile {
  generatedAt: string;
  command: string;
  results: AtResult[];
}

const RESULTS_JSON = resolve(VERIFICATION_DIR, 'results.json');
const RESULTS_MD = resolve(VERIFICATION_DIR, 'results.md');
const USAGE_JSON = resolve(VERIFICATION_DIR, 'usage.json');

const args = process.argv.slice(2);
const deployed = args.includes('--deployed');
const heldout = args.includes('--heldout');
const onlyIndex = args.indexOf('--only');
const only =
  onlyIndex >= 0
    ? (args[onlyIndex + 1] ?? '')
        .split(',')
        .map((id) => id.trim().toUpperCase())
        .filter(Boolean)
    : null;

const selected: AtEntry[] = deployed
  ? [DEPLOYED_TEST]
  : heldout
    ? HELDOUT_TESTS
    : only
    ? ACCEPTANCE_TESTS.filter((test) => only.includes(test.id))
    : ACCEPTANCE_TESTS;

if (selected.length === 0) {
  console.error(`No acceptance test matches ${only?.join(', ')}`);
  process.exit(2);
}

let quotaStop: string | null = null;

async function runOne(entry: AtEntry): Promise<AtResult> {
  const startedAt = Date.now();
  const notRun = (reason: string): AtResult =>
    makeResult({
      id: entry.id,
      title: entry.title,
      startedAt,
      status: 'NOT RUN',
      summary: scrub(reason),
      notRunReason: scrub(reason),
    });

  if (entry.usesApi && quotaStop) return notRun(`Skipped after a quota or billing error earlier in this run: ${quotaStop}`);

  let run: AtRunner;
  try {
    const loaded = (await import(new URL(entry.module, new URL('../tests/at/', import.meta.url)).href)) as {
      run?: AtRunner;
    };
    if (typeof loaded.run !== 'function') return notRun(`tests/at/${entry.module.slice(2)} does not export run()`);
    run = loaded.run;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/Cannot find module|ERR_MODULE_NOT_FOUND/.test(message) && message.includes(entry.module.slice(2))) {
      return notRun(`Runner tests/at/${entry.module.slice(2)} does not exist yet.`);
    }
    return makeResult({
      id: entry.id,
      title: entry.title,
      startedAt,
      status: 'FAIL',
      summary: `The runner could not be loaded: ${scrub(message).slice(0, 300)}`,
      failures: [{ input: entry.module, expected: 'module loads', actual: scrub(message).slice(0, 2000) }],
    });
  }

  try {
    return await run(createContext(entry.id));
  } catch (error) {
    if (error instanceof QuotaExhaustedError) {
      quotaStop = error.message;
      return notRun(error.message);
    }
    if (error instanceof NoKeyError) return notRun(error.message);
    const message = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ''}` : String(error);
    return makeResult({
      id: entry.id,
      title: entry.title,
      startedAt,
      status: 'FAIL',
      summary: `The runner threw: ${scrub(message).split('\n')[0]?.slice(0, 300)}`,
      failures: [{ input: 'runner', expected: 'completes', actual: scrub(message).slice(0, 2000) }],
    });
  }
}

function toMarkdown(file: ResultsFile): string {
  const lines: string[] = [];
  lines.push('# Verification results', '');
  lines.push(`Written by \`${file.command}\` at ${file.generatedAt}.`, '');
  lines.push('| ID | What | Status | Numbers | Evidence |');
  lines.push('|---|---|---|---|---|');
  for (const result of file.results) {
    const evidence = result.evidence.map((path) => `\`${path}\``).join('<br>') || '-';
    const summary = result.summary.replace(/\|/g, '\\|').replace(/\n/g, ' ');
    lines.push(`| ${result.id} | ${result.title} | **${result.status}** | ${summary} | ${evidence} |`);
  }
  lines.push('');
  for (const result of file.results) {
    if (result.failures.length === 0) continue;
    lines.push(`## ${result.id}: ${result.failures.length} failure${result.failures.length === 1 ? '' : 's'}`, '');
    for (const failure of result.failures) {
      lines.push(`- **${failure.input}**`);
      lines.push(`  - expected: ${failure.expected.replace(/\n/g, ' ')}`);
      lines.push(`  - actual: ${failure.actual.replace(/\n/g, ' ').slice(0, 800)}`);
      if (failure.reason) lines.push(`  - reason: ${failure.reason.replace(/\n/g, ' ').slice(0, 800)}`);
    }
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

function sortById(results: AtResult[]): AtResult[] {
  // AT-1H sorts right after AT-1.
  const number = (id: string) => (/\d/.test(id) ? Number(id.replace(/\D/g, '')) + (/H$/.test(id) ? 0.5 : 0) : 99);
  return [...results].sort((a, b) => number(a.id) - number(b.id));
}

mkdirSync(VERIFICATION_DIR, { recursive: true });

const fresh: AtResult[] = [];
for (const entry of selected) {
  console.log(`\n=== ${entry.id}: ${entry.title}`);
  const result = await runOne(entry);
  fresh.push(result);
  console.log(`=== ${entry.id}: ${result.status} (${Math.round(result.durationMs / 1000)} s) ${result.summary}`);
  for (const failure of result.failures.slice(0, 12)) {
    console.log(`    - ${failure.input}: expected ${failure.expected.slice(0, 120)}; got ${failure.actual.slice(0, 200)}`);
  }
  if (result.failures.length > 12) console.log(`    ... and ${result.failures.length - 12} more (see results.md)`);
}

// A full run replaces the file. A partial run replaces only the tests it ran.
let merged = fresh;
if ((only || deployed || heldout) && existsSync(RESULTS_JSON)) {
  const previous = (JSON.parse(readFileSync(RESULTS_JSON, 'utf8')) as ResultsFile).results;
  const freshIds = new Set(fresh.map((result) => result.id));
  merged = [...previous.filter((result) => !freshIds.has(result.id)), ...fresh];
}

const file: ResultsFile = {
  generatedAt: new Date().toISOString(),
  command: `npm run ${deployed ? 'verify:deployed' : 'verify'}${heldout ? ' -- --heldout' : only ? ` -- --only ${only.join(',')}` : ''}`,
  results: sortById(merged),
};
writeFileSync(RESULTS_JSON, `${scrub(JSON.stringify(file, null, 2))}\n`);
writeFileSync(RESULTS_MD, scrub(toMarkdown(file)));
writeFileSync(USAGE_JSON, `${JSON.stringify(summariseUsage(), null, 2)}\n`);

console.log('\nID     Status   Summary');
for (const result of file.results) {
  console.log(`${result.id.padEnd(6)} ${result.status.padEnd(8)} ${result.summary}`);
}
console.log(`\nWrote verification/results.json and verification/results.md`);

process.exit(fresh.every((result) => result.status === 'PASS') ? 0 : 1);
