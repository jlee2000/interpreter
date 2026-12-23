import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import type { GeminiService, GeminiTransport, ModelConfig } from '../../src/contracts';
import { ROOT, scrub } from './env';
import { judge, type JudgeVerdict, type Rubric } from './judge';
import { createNodeGemini, setUsageSource } from './nodeGemini';
import type { AtFailure, AtResult, AtStatus, AudioManifest, ScreenManifest } from './types';

/**
 * What every acceptance-test runner gets. A runner is a module in tests/at/ that
 * exports `run(ctx): Promise<AtResult>`. It must not print or store the API key:
 * `writeEvidence` scrubs text, but build your evidence from fixture and model text only.
 */
export interface AtContext {
  /** The app's Gemini service on a cached, counted transport. Throws NoKeyError without a key. */
  gemini(): GeminiService;
  transport(): GeminiTransport;
  models(): ModelConfig;
  /** The key, for Live sessions only. Never print it. */
  apiKey(): string;
  /** Grade with a rubric from tests/judges/. Cached like every other call. */
  judge(rubric: Rubric, payload: Record<string, unknown>): Promise<JudgeVerdict>;
  /** Write a file under verification/<id>/ and return its path relative to the project root. */
  writeEvidence(name: string, data: unknown): string;
  /** Progress line on the console. */
  log(message: string): void;
}

export type AtRunner = (ctx: AtContext) => Promise<AtResult>;

export const VERIFICATION_DIR = resolve(ROOT, 'verification');

export function createContext(id: string): AtContext {
  const dir = resolve(VERIFICATION_DIR, id.toLowerCase().replace(/[^a-z0-9]+/g, ''));
  setUsageSource(id);
  return {
    gemini: () => createNodeGemini().service,
    transport: () => createNodeGemini().transport,
    models: () => createNodeGemini().models,
    apiKey: () => createNodeGemini().apiKey,
    judge: (rubric, payload) => {
      const node = createNodeGemini();
      return judge(node.transport, node.models, rubric, payload);
    },
    writeEvidence(name, data) {
      const file = resolve(dir, name);
      mkdirSync(dirname(file), { recursive: true });
      const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
      writeFileSync(file, scrub(text));
      return relative(ROOT, file);
    },
    log(message) {
      process.stdout.write(`  [${id}] ${scrub(message)}\n`);
    },
  };
}

// ---------- Building results ----------

export function makeResult(input: {
  id: string;
  title: string;
  startedAt: number;
  status: AtStatus;
  summary: string;
  metrics?: Record<string, number | string | boolean>;
  failures?: AtFailure[];
  evidence?: string[];
  notRunReason?: string;
}): AtResult {
  return {
    id: input.id,
    title: input.title,
    status: input.status,
    summary: input.summary,
    metrics: input.metrics ?? {},
    failures: input.failures ?? [],
    evidence: input.evidence ?? [],
    startedAt: new Date(input.startedAt).toISOString(),
    durationMs: Date.now() - input.startedAt,
    ...(input.notRunReason ? { notRunReason: input.notRunReason } : {}),
  };
}

export const pct = (part: number, whole: number): number => (whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10);

// ---------- Fixtures ----------

export const FIXTURES = resolve(ROOT, 'tests', 'fixtures');

export function loadJson<T>(pathFromRoot: string): T {
  return JSON.parse(readFileSync(resolve(ROOT, pathFromRoot), 'utf8')) as T;
}

export const loadAudioManifest = (): AudioManifest => loadJson<AudioManifest>('tests/fixtures/audio/manifest.json');
export const loadScreenManifest = (): ScreenManifest => loadJson<ScreenManifest>('tests/fixtures/screens/manifest.json');

export function readFixture(pathFromFixtures: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(FIXTURES, pathFromFixtures)));
}

/**
 * Samples of a 16-bit PCM WAV file. Walks the RIFF chunks to find `data`:
 * files written by `afconvert` pad the header to 4096 bytes, so never assume 44.
 */
export function wavSamples(bytes: Uint8Array): Int16Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const size = view.getUint32(offset + 4, true);
    if (tag(offset) === 'data') {
      const start = offset + 8;
      const length = Math.min(size, bytes.byteLength - start) & ~1;
      return new Int16Array(bytes.buffer.slice(bytes.byteOffset + start, bytes.byteOffset + start + length));
    }
    offset += 8 + size + (size % 2);
  }
  throw new Error('WAV file has no data chunk');
}

// ---------- Text comparison ----------

/** Lowercase, NFKC, with punctuation, symbols and whitespace removed. */
export function normaliseText(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\p{P}\p{S}\p{Z}\s]/gu, '');
}

export function levenshtein(a: string, b: string): number {
  const s = Array.from(a);
  const t = Array.from(b);
  if (s.length === 0) return t.length;
  if (t.length === 0) return s.length;
  let previous = Array.from({ length: t.length + 1 }, (_, i) => i);
  for (let i = 1; i <= s.length; i++) {
    const current = [i];
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + cost);
    }
    previous = current;
  }
  return previous[t.length] ?? 0;
}

/** 1 minus the normalised edit distance, after `normaliseText`. 1 means identical. */
export function similarity(a: string, b: string): number {
  const x = normaliseText(a);
  const y = normaliseText(b);
  const longest = Math.max(Array.from(x).length, Array.from(y).length);
  if (longest === 0) return 1;
  return 1 - levenshtein(x, y) / longest;
}

/** Best similarity of `actual` against the expected text and any accepted variants. */
export function bestSimilarity(actual: string, expected: string, variants: string[] = []): number {
  return Math.max(...[expected, ...variants].map((candidate) => similarity(actual, candidate)));
}

/**
 * Character accuracy for OCR-style checks. Strict: only whitespace is ignored. Punctuation,
 * full-width versus half-width forms and emoji all count as characters that must match.
 */
export function characterAccuracy(actual: string, expected: string): number {
  const squash = (text: string) => text.replace(/\s+/g, '');
  const x = squash(actual);
  const y = squash(expected);
  const longest = Math.max(Array.from(x).length, Array.from(y).length);
  if (longest === 0) return 1;
  return 1 - levenshtein(x, y) / longest;
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index] ?? NaN;
}

// ---------- Running tools ----------

export interface CommandResult {
  code: number;
  output: string;
}

/** Run a command from the project root, capturing combined output (key scrubbed). */
export function runCommand(
  command: string,
  args: string[],
  options: { env?: Record<string, string>; timeoutMs?: number } = {},
): Promise<CommandResult> {
  return new Promise((done) => {
    const child = spawn(command, args, {
      cwd: ROOT,
      env: { ...process.env, ...options.env, FORCE_COLOR: '0', NO_COLOR: '1' },
    });
    let output = '';
    const timer = options.timeoutMs
      ? setTimeout(() => {
          output += `\n[timed out after ${options.timeoutMs} ms]\n`;
          child.kill('SIGKILL');
        }, options.timeoutMs)
      : null;
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      done({ code: code ?? 1, output: scrub(output) });
    });
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      done({ code: 1, output: scrub(`${output}\n${String(error)}`) });
    });
  });
}

/** The last lines of a long output, for evidence files and failure messages. */
export const tail = (text: string, lines = 40): string => text.trimEnd().split('\n').slice(-lines).join('\n');
