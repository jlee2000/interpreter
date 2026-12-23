import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { makeResult, runCommand, tail, type AtContext } from '../lib/at';
import { getApiKey, ROOT } from '../lib/env';
import type { AtFailure, AtResult } from '../lib/types';

/**
 * AT-9: build hygiene.
 * - typecheck, lint, unit tests and build all succeed, and the build prints no warnings
 * - neither dist/, the tracked files, nor git history holds the key value or anything shaped like a Google API key
 * - no personal information: no email address outside an allowlist, no home-directory path,
 *   no operating-system user name, none of the terms in the optional git-ignored file `.pii-terms.local`,
 *   and every commit is authored with the GitHub noreply identity
 */

const ID = 'AT-9';
const TITLE = 'Build hygiene';

const KEY_SHAPE = /AIza[0-9A-Za-z_-]{35}/g;
// A domain label starts with a letter or digit and the last label is alphabetic, as in any
// real address. That keeps `name@1.2.3` and log fragments such as `Starting@-0.0` out.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const ALLOWED_EMAIL_DOMAINS = ['users.noreply.github.com', 'example.com', 'example.org', 'example.net'];
/** Things that look like an email address but are package specifiers (`name@1.2.3`) or asset names. */
const NOT_AN_EMAIL = /@\d+\.\d+(\.\d+)?([-+][\w.]+)?$|\.(png|jpg|jpeg|svg|webp|js|ts|css)$/i;
const BINARY_EXTENSIONS = /\.(png|jpg|jpeg|webp|gif|ico|wav|aiff|mp3|woff2?|ttf|otf|wasm|zip|gz|pdf)$/i;
/** Lockfiles are full of scoped package names and hashes; they are scanned for the key only. */
const KEY_ONLY_FILES = /(^|\/)package-lock\.json$/;

interface Finding {
  where: string;
  what: string;
}

function personalTerms(): string[] {
  const terms = new Set<string>();
  const user = userInfo().username;
  if (user && user.length >= 4) terms.add(user.toLowerCase());
  const file = resolve(ROOT, '.pii-terms.local');
  if (existsSync(file)) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const term = line.trim().toLowerCase();
      if (term && !term.startsWith('#')) terms.add(term);
    }
  }
  return [...terms];
}

/** Scan one piece of text. Findings never include the matched secret itself. */
function scanText(where: string, text: string, terms: string[], keyOnly: boolean): Finding[] {
  const findings: Finding[] = [];
  const key = getApiKey();
  if (key && text.includes(key)) findings.push({ where, what: 'contains the API key value' });
  const shaped = text.match(KEY_SHAPE);
  if (shaped) findings.push({ where, what: `contains ${shaped.length} string(s) shaped like a Google API key` });
  if (keyOnly) return findings;

  for (const match of text.match(EMAIL) ?? []) {
    if (NOT_AN_EMAIL.test(match)) continue;
    const domain = match.slice(match.lastIndexOf('@') + 1).toLowerCase();
    if (ALLOWED_EMAIL_DOMAINS.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`))) continue;
    findings.push({ where, what: `contains an email address at ${domain}` });
  }
  if (/\/(Users|home)\/[A-Za-z][A-Za-z0-9._-]+\//.test(text)) {
    findings.push({ where, what: 'contains a home-directory path' });
  }
  const lower = text.toLowerCase();
  terms.forEach((term, index) => {
    if (lower.includes(term)) findings.push({ where, what: `contains personal term #${index + 1}` });
  });
  return findings;
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function scanFiles(files: string[], terms: string[]): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    const where = relative(ROOT, file);
    findings.push(...scanText(`${where} (file name)`, where, terms, false));
    if (BINARY_EXTENSIONS.test(file)) continue;
    let text: string;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    findings.push(...scanText(where, text, terms, KEY_ONLY_FILES.test(where)));
  }
  return findings;
}

/** Stream `git log -p` through the scanner commit by commit, so history of any size fits in memory. */
function scanHistory(terms: string[]): Promise<{ findings: Finding[]; commits: number }> {
  return new Promise((done) => {
    const child = spawn('git', ['log', '--all', '-p', '--no-color', '--no-ext-diff', '--format=%x00commit %H%nAuthor: %an <%ae>%nCommitter: %cn <%ce>%n%B'], {
      cwd: ROOT,
    });
    const findings: Finding[] = [];
    let commits = 0;
    let buffer = '';

    const scanCommit = (chunk: string) => {
      if (!chunk.trim()) return;
      commits += 1;
      const hash = /^commit ([0-9a-f]{7,40})/.exec(chunk)?.[1]?.slice(0, 7) ?? 'unknown';
      // Split the patch by file so a lockfile hunk is scanned for the key only.
      const [header = '', ...fileDiffs] = chunk.split(/^diff --git /m);
      findings.push(...scanText(`commit ${hash} (message and author)`, header, terms, false));
      const author = /^Author: (.*) <(.*)>$/m.exec(header);
      const committer = /^Committer: (.*) <(.*)>$/m.exec(header);
      for (const [role, match] of [
        ['author', author],
        ['committer', committer],
      ] as const) {
        const email = match?.[2] ?? '';
        if (!email.endsWith('@users.noreply.github.com')) {
          findings.push({ where: `commit ${hash}`, what: `${role} email is not a GitHub noreply address` });
        }
      }
      for (const fileDiff of fileDiffs) {
        const path = /^a\/(\S+)/.exec(fileDiff)?.[1] ?? 'unknown';
        const added = fileDiff
          .split('\n')
          .filter((line) => (line.startsWith('+') || line.startsWith('-')) && !line.startsWith('+++') && !line.startsWith('---'))
          .join('\n');
        findings.push(...scanText(`commit ${hash}: ${path}`, added, terms, KEY_ONLY_FILES.test(path)));
      }
    };

    child.stdout.on('data', (data: Buffer) => {
      buffer += data.toString('utf8');
      let cut = buffer.indexOf('\0', 1);
      while (cut >= 0) {
        scanCommit(buffer.slice(0, cut).replace(/^\0/, ''));
        buffer = buffer.slice(cut);
        cut = buffer.indexOf('\0', 1);
      }
    });
    child.on('close', () => {
      scanCommit(buffer.replace(/^\0/, ''));
      done({ findings, commits });
    });
    child.on('error', () => done({ findings: [{ where: 'git log', what: 'could not be run' }], commits }));
  });
}

export async function run(ctx: AtContext): Promise<AtResult> {
  const startedAt = Date.now();
  const failures: AtFailure[] = [];
  const evidence: string[] = [];
  const metrics: Record<string, number | string | boolean> = {};

  const steps: Array<{ name: string; command: string; args: string[]; timeoutMs: number }> = [
    { name: 'typecheck', command: 'npm', args: ['run', 'typecheck'], timeoutMs: 5 * 60_000 },
    { name: 'lint', command: 'npm', args: ['run', 'lint'], timeoutMs: 5 * 60_000 },
    { name: 'unit-tests', command: 'npx', args: ['vitest', 'run'], timeoutMs: 15 * 60_000 },
    { name: 'build', command: 'npm', args: ['run', 'build'], timeoutMs: 10 * 60_000 },
  ];
  for (const step of steps) {
    ctx.log(`${step.command} ${step.args.join(' ')}`);
    const result = await runCommand(step.command, step.args, { timeoutMs: step.timeoutMs });
    evidence.push(ctx.writeEvidence(`${step.name}.log`, result.output));
    metrics[step.name] = result.code === 0 ? 'ok' : `exit ${result.code}`;
    if (result.code !== 0) {
      failures.push({ input: step.name, expected: 'exit code 0', actual: `exit ${result.code}`, reason: tail(result.output, 25) });
    }
    if (step.name === 'unit-tests') {
      const counts = /Tests\s+(?:(\d+) failed \| )?(\d+) passed/.exec(result.output);
      if (counts) metrics.unitTestsPassed = Number(counts[2]);
    }
    if (step.name === 'build' && result.code === 0) {
      // A clean build prints only these kinds of line. Anything else (a warning, a notice,
      // a deprecation) counts against "build is clean", whatever word it uses.
      const expected = [
        /^$/,
        /^> /, // npm's echo of the script
        /^vite v[\d.]+ building /,
        /^transforming\.\.\.$/,
        /^✓ \d+ modules transformed\.$/,
        /^rendering chunks\.\.\.$/,
        /^computing gzip size\.\.\.$/,
        /^dist\/\S+\s+[\d.,]+ kB( │ gzip:\s+[\d.,]+ kB)?$/,
        /^✓ built in [\d.]+ ?(ms|s)$/,
      ];
      const warnings = result.output
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => !expected.some((pattern) => pattern.test(line)));
      metrics.buildWarnings = warnings.length;
      if (warnings.length > 0) {
        failures.push({ input: 'build', expected: 'no warnings', actual: `${warnings.length} warning line(s)`, reason: warnings.slice(0, 10).join('\n') });
      }
    }
  }

  const terms = personalTerms();
  metrics.personalTermsChecked = terms.length;

  const distDir = resolve(ROOT, 'dist');
  const distFiles = existsSync(distDir) ? walk(distDir) : [];
  metrics.distFiles = distFiles.length;
  if (distFiles.length === 0) failures.push({ input: 'dist/', expected: 'a build to scan', actual: 'dist/ is missing or empty' });

  const tracked = (await runCommand('git', ['ls-files', '-z'])).output
    .split('\0')
    .filter(Boolean)
    .map((path) => resolve(ROOT, path))
    .filter((path) => existsSync(path));
  metrics.trackedFiles = tracked.length;

  const history = await scanHistory(terms);
  metrics.commitsScanned = history.commits;
  if (history.commits === 0) failures.push({ input: 'git history', expected: 'commits to scan', actual: 'none found' });

  const findings = [
    ...scanFiles(distFiles, terms).map((f) => ({ ...f, scope: 'dist' })),
    ...scanFiles(tracked, terms).map((f) => ({ ...f, scope: 'tracked files' })),
    ...history.findings.map((f) => ({ ...f, scope: 'git history' })),
  ];
  metrics.secretOrPersonalFindings = findings.length;
  evidence.push(ctx.writeEvidence('scan.json', { checkedAt: new Date().toISOString(), termsChecked: terms.length, distFiles: distFiles.length, trackedFiles: tracked.length, commits: history.commits, findings }));
  for (const finding of findings) {
    failures.push({ input: `${finding.scope}: ${finding.where}`, expected: 'no key and no personal information', actual: finding.what });
  }

  return makeResult({
    id: ID,
    title: TITLE,
    startedAt,
    status: failures.length === 0 ? 'PASS' : 'FAIL',
    summary:
      `typecheck ${metrics.typecheck}, lint ${metrics.lint}, unit tests ${metrics['unit-tests']}` +
      `${metrics.unitTestsPassed !== undefined ? ` (${metrics.unitTestsPassed} passed)` : ''}, build ${metrics.build}` +
      `${metrics.buildWarnings !== undefined ? ` with ${metrics.buildWarnings} warnings` : ''}; ` +
      `${findings.length} key or personal-information findings across ${distFiles.length} dist files, ${tracked.length} tracked files and ${history.commits} commits.`,
    metrics,
    failures,
    evidence,
  });
}
