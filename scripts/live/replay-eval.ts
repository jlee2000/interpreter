/**
 * Re-evaluate a recorded AT-5 run offline: replay its server messages through the current
 * coordinator, then apply the same checks and the same (cached) judge as AT-5.
 *
 *   npx tsx scripts/live/replay-eval.ts <cache key> [--json out.json]
 *
 * Needs tests/.cache/live/<key>-main.json (the run log, for what was played when) and
 * <key>-main.jsonl (the recording). Judge calls go through the cached transport, so a
 * candidate judged before costs nothing. Never streams.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadAudioManifest } from '../../tests/lib/at';
import { CACHE_ROOT } from '../../tests/lib/cache';
import { judge } from '../../tests/lib/judge';
import { createNodeGemini } from '../../tests/lib/nodeGemini';
import { evaluate } from './evaluate';
import type { RunLog } from './harness';
import { loadRecording, replay } from './recording';

const key = process.argv[2];
if (!key) {
  console.error('usage: npx tsx scripts/live/replay-eval.ts <cache key> [--json out.json]');
  process.exit(2);
}
const jsonIndex = process.argv.indexOf('--json');
const cached = JSON.parse(readFileSync(resolve(CACHE_ROOT, 'live', `${key}-main.json`), 'utf8')) as { log: RunLog };
const entries = loadRecording(resolve(CACHE_ROOT, 'live', `${key}-main.jsonl`));
const t0 = (entries.find((e) => e.kind === 'mark' && e.event === 't0') as { t: number } | undefined)?.t ?? 0;
const result = replay(entries, { home: 'en', partner: 'ja' });

const firstTranslation = new Map<string, number>();
for (const { t, event } of result.events) {
  if (event.type === 'row' && event.row.translation && !firstTranslation.has(event.row.id)) firstTranslation.set(event.row.id, t - t0);
}
const audio = result.events.flatMap(({ t, event }) =>
  event.type === 'audio' && (event.samples[0] ?? 0) > 500
    ? [{ t: t - t0, target: event.target, rowId: event.rowId, ms: Math.round(event.samples.length / 24), peak: event.samples[0] ?? 0 }]
    : [],
);
const log: RunLog = {
  ...cached.log,
  rows: result.rows.map((row) => ({ ...row, at: row.at - t0, firstTranslationT: firstTranslation.get(row.id) ?? null, finalT: null })),
  audio,
};
const { plays } = evaluate(log, loadAudioManifest());
const node = createNodeGemini();
const segments: Array<{ play: number; fixture: string; segment: number; pass: boolean; candidate: string; reason: string }> = [];
for (const play of plays) {
  for (const s of play.segments) {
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
    segments.push({ play: play.play.index, fixture: play.fixture.id, segment: s.instance.segmentIndex, pass, candidate: s.candidate, reason });
  }
}
const single = plays.filter((p) => p.correctSession !== undefined);
const passed = segments.filter((s) => s.pass).length;
const summary = {
  key,
  rows: log.rows.length,
  rightSession: `${single.filter((p) => p.correctSession).length}/${single.length}`,
  translations: `${passed}/${segments.length} (${Math.round((passed / segments.length) * 1000) / 10}%)`,
  dialogues: plays.filter((p) => p.dialogue).map((p) => `${p.fixture.id}:${p.dialogue?.ok ? 'ok' : `FAIL ${p.dialogue?.actual.join(',')}`}`),
  silence: `${plays.filter((p) => p.silence?.ok).length}/${plays.filter((p) => p.silence).length}`,
};
console.log(JSON.stringify(summary));
for (const s of segments.filter((x) => !x.pass)) console.log(`  FAIL ${s.fixture}#${s.segment} (play ${s.play}) | ${s.candidate.slice(0, 70)}`);
if (jsonIndex > 0) writeFileSync(process.argv[jsonIndex + 1]!, JSON.stringify({ summary, segments }, null, 1));
