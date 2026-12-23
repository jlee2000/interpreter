/**
 * Experiment: does a system instruction in the setup message help the Live translation
 * model with the errors AT-5 found? Streams one short schedule twice through the real
 * coordinator (first with the instruction below, then without), judges every fixture with
 * the AT-5 rubric and compares, also with the same fixtures in AT-5 run 2.
 *
 * Result (2026-12-23, 89 s + 90 s): not adopted. With the instruction each session also
 * emitted text in the other language (two controls failed, hallucinated sentences appended)
 * and first output was slower; the targets that improved over run 2 improved equally without it.
 *
 *   npx tsx scripts/live/instruction-probe.ts [run-2 cache key]
 *
 * About 1.5 min of streaming per run, logged with recordUsage. The key comes from .env and
 * is never printed. Results: tests/.cache/live/instruction-experiment.json.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LanguageConfig } from '../../src/contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../src/config/languages';
import { MODELS } from '../../src/gemini/models';
import { loadAudioManifest, readFixture, wavSamples } from '../../tests/lib/at';
import { CACHE_ROOT } from '../../tests/lib/cache';
import { getApiKey, ROOT, scrub } from '../../tests/lib/env';
import { judge } from '../../tests/lib/judge';
import { createNodeGemini } from '../../tests/lib/nodeGemini';
import { recordUsage } from '../../tests/lib/usage';
import { evaluate } from './evaluate';
import { runLive, silenceItem, type RunLog } from './harness';

/** The instruction under test, built from the language configuration (no language named in code). */
function translationInstruction(home: LanguageConfig, other: LanguageConfig): string {
  return [
    `The speakers use only ${home.name} and ${other.name}.`,
    'Translate everything that is said, completely and faithfully, including single words and short interjections.',
    'Keep numbers, dates, times, prices and place names exact.',
    'Keep questions as questions and requests as requests.',
  ].join(' ');
}

/** Fixtures that failed in AT-5 for model reasons, then three that passed, as controls. */
const TARGETS = ['ja-question', 'ja-date-time', 'ja-casual', 'ja-plans', 'en-interjection'];
const CONTROLS = ['ja-greeting', 'en-question', 'en-numbers-price'];
const ORDER = ['ja-greeting', 'en-question', 'ja-question', 'en-interjection', 'ja-date-time', 'en-numbers-price', 'ja-casual', 'ja-plans'];
const GAP_MS = 5000;

const key = getApiKey();
if (!key) {
  console.error('GEMINI_API_KEY is missing from .env');
  process.exit(2);
}
const manifest = loadAudioManifest();
const partner = PARTNER_LANGUAGES.find((p) => manifest.fixtures.some((f) => f.language === p.code))!;
const instruction = translationInstruction(HOME_LANGUAGE, partner);
const fixture = (id: string) => {
  const found = manifest.fixtures.find((f) => f.id === id);
  if (!found) throw new Error(`no fixture ${id}`);
  return found;
};

async function stream(variant: 'with' | 'without'): Promise<RunLog> {
  const log = await runLive(
    {
      apiKey: key!,
      model: MODELS.liveTranslate,
      apiVersion: MODELS.apiVersion,
      home: HOME_LANGUAGE.code,
      partner: partner.code,
      recordTo: resolve(CACHE_ROOT, 'live', `instruction-${variant}.jsonl`),
      ...(variant === 'with' ? { systemInstruction: instruction } : {}),
      log: (line) => {
        if (!line.startsWith('trace')) console.log(`  [${variant}] ${scrub(line)}`);
      },
    },
    async (run) => {
      await run.play(silenceItem(1000));
      let previous = '';
      for (const id of ORDER) {
        const f = fixture(id);
        void run.play({ id, samples: wavSamples(readFixture(`audio/${f.file}`)) });
        await run.play(silenceItem(GAP_MS + (f.language === previous ? 1000 : 0)));
        previous = f.language;
        if (run.log.fatal) return;
      }
      await run.waitFor(() => false, 4000);
    },
  );
  recordUsage({
    kind: 'live',
    at: new Date().toISOString(),
    model: MODELS.liveTranslate,
    sessions: 2,
    seconds: Math.round(log.seconds),
    source: `live-instruction-${variant}`,
  });
  return log;
}

interface Outcome {
  fixture: string;
  pass: boolean;
  candidate: string;
  reason: string;
  firstOutputMs: number | null;
}

async function judged(log: RunLog): Promise<Outcome[]> {
  const node = createNodeGemini();
  const out: Outcome[] = [];
  for (const play of evaluate(log, manifest).plays) {
    const s = play.segments[0];
    if (!s) continue;
    let pass = false;
    let reason = 'no translation';
    if (s.answered) {
      const verdict = await judge(node.transport, node.models, 'translation', {
        sourceLanguage: s.instance.language,
        targetLanguage: s.instance.other,
        source: s.instance.text,
        reference: s.instance.reference,
        candidate: s.candidate,
        speech: true,
      });
      pass = verdict.pass;
      reason = verdict.reason;
    }
    out.push({ fixture: play.fixture.id, pass, candidate: s.candidate, reason, firstOutputMs: play.firstOutputMs });
  }
  return out;
}

/** The same fixtures in AT-5 run 2 (first pass), from its evidence file. */
function runTwo(): Map<string, { pass: boolean; firstOutputMs: number | null; candidate: string }> {
  const file = resolve(ROOT, 'verification', 'at5', 'fixtures.json');
  const map = new Map<string, { pass: boolean; firstOutputMs: number | null; candidate: string }>();
  if (!existsSync(file)) return map;
  type Play = { fixture: string; firstOutputMs: number | null; segments: Array<{ verdict: { pass: boolean; candidate: string } | null }> };
  for (const p of JSON.parse(readFileSync(file, 'utf8')) as Play[]) {
    if (map.has(p.fixture)) continue;
    const v = p.segments[0]?.verdict;
    map.set(p.fixture, { pass: v?.pass ?? false, firstOutputMs: p.firstOutputMs, candidate: v?.candidate ?? '' });
  }
  return map;
}

console.log(`instruction: ${instruction}`);
const withLog = await stream('with');
if (withLog.fatal || withLog.plays.length === 0) {
  console.log(`the setup with the instruction failed: ${scrub(JSON.stringify(withLog.fatal))}`);
  writeFileSync(resolve(CACHE_ROOT, 'live', 'instruction-experiment.json'), JSON.stringify({ instruction, fatal: withLog.fatal }, null, 1));
  process.exit(1);
}
const withResults = await judged(withLog);
const withoutLog = await stream('without');
const withoutResults = await judged(withoutLog);
const previous = runTwo();

const rows = ORDER.map((id) => {
  const a = withResults.find((r) => r.fixture === id);
  const b = withoutResults.find((r) => r.fixture === id);
  const c = previous.get(id);
  return { id, role: TARGETS.includes(id) ? 'target' : CONTROLS.includes(id) ? 'control' : '', with: a, without: b, run2: c };
});
const mark = (pass: boolean | undefined) => (pass === undefined ? '  -  ' : pass ? 'pass ' : 'FAIL ');
const ms = (value: number | null | undefined) => (value == null ? '   -  ' : `${(value / 1000).toFixed(1).padStart(5)}s`);
console.log('\nfixture            role     with         without      run 2');
for (const r of rows) {
  console.log(
    `${r.id.padEnd(18)} ${r.role.padEnd(8)} ${mark(r.with?.pass)}${ms(r.with?.firstOutputMs)}  ${mark(r.without?.pass)}${ms(r.without?.firstOutputMs)}  ${mark(r.run2?.pass)}${ms(r.run2?.firstOutputMs)}`,
  );
}
for (const r of rows) {
  console.log(`\n${r.id}\n  with:    ${r.with?.candidate ?? ''}\n  without: ${r.without?.candidate ?? ''}\n  run 2:   ${r.run2?.candidate ?? ''}`);
  if (r.with && !r.with.pass) console.log(`  (with) ${r.with.reason}`);
}
console.log(`\nstreamed ${withLog.seconds.toFixed(0)} s + ${withoutLog.seconds.toFixed(0)} s`);
writeFileSync(
  resolve(CACHE_ROOT, 'live', 'instruction-experiment.json'),
  JSON.stringify({ instruction, rows, seconds: [withLog.seconds, withoutLog.seconds] }, null, 1),
);
