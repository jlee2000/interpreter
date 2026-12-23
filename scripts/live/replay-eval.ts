/**
 * Re-evaluate a recorded AT-5 run offline: replay its server messages through the current
 * coordinator, then apply the same checks and the same (cached) judge as AT-5.
 *
 *   npx tsx scripts/live/replay-eval.ts <cache key> [--json out.json]
 *   npx tsx scripts/live/replay-eval.ts --recording tests/.cache/live/instruction-with.jsonl [--schedule instruction]
 *
 * With a cache key it needs tests/.cache/live/<key>-main.json (the run log, for what was played
 * when) and <key>-main.jsonl (the recording). A bare recording gives what was played from its
 * play marks, or from the named schedule for recordings made before those marks existed.
 * Judge calls go through the cached transport, so a candidate judged before costs nothing.
 * Never streams.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadAudioManifest, readFixture, wavSamples } from '../../tests/lib/at';
import { CACHE_ROOT } from '../../tests/lib/cache';
import { judge } from '../../tests/lib/judge';
import { createNodeGemini } from '../../tests/lib/nodeGemini';
import { evaluate, lastAnswerPerSession, latencyStats } from './evaluate';
import type { RunLog } from './harness';
import { scheduleItems } from './instruction-schedule';
import { loadRecording, playsFromRecording, replay } from './recording';

const args = process.argv.slice(2);
const option = (name: string) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
};
const recordingPath = option('recording');
const key = recordingPath ? undefined : args[0];
if (!key && !recordingPath) {
  console.error('usage: npx tsx scripts/live/replay-eval.ts <cache key> | --recording <file> [--schedule instruction] [--json out.json]');
  process.exit(2);
}
const jsonOut = option('json');
const entries = loadRecording(recordingPath ? resolve(recordingPath) : resolve(CACHE_ROOT, 'live', `${key}-main.jsonl`));
const emptyLog: RunLog = {
  t0Epoch: 0,
  model: '',
  connectMs: null,
  plays: [],
  rows: [],
  audio: [],
  states: [],
  traces: [],
  notices: [],
  fatal: null,
  endState: '',
  seconds: 0,
  measurements: [],
};
const cached: { log: RunLog } = key
  ? (JSON.parse(readFileSync(resolve(CACHE_ROOT, 'live', `${key}-main.json`), 'utf8')) as { log: RunLog })
  : {
      log: {
        ...emptyLog,
        plays: playsFromRecording(
          entries,
          option('schedule') === 'instruction'
            ? scheduleItems(loadAudioManifest(), (file) => wavSamples(readFixture(`audio/${file}`)).length)
            : undefined,
        ),
      },
    };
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
const latency = latencyStats(plays);
const ms = (value: number | null) => (value === null ? 'no output' : `${(value / 1000).toFixed(2)} s`);
const summary = {
  run: key ?? recordingPath,
  rows: log.rows.length,
  rightSession: `${single.filter((p) => p.correctSession).length}/${single.length}`,
  translations: `${passed}/${segments.length} (${Math.round((passed / Math.max(1, segments.length)) * 1000) / 10}%)`,
  dialogues: plays.filter((p) => p.dialogue).map((p) => `${p.fixture.id}:${p.dialogue?.ok ? 'ok' : `FAIL ${p.dialogue?.actual.join(',')}`}`),
  silence: `${plays.filter((p) => p.silence?.ok).length}/${plays.filter((p) => p.silence).length}`,
  latency: `median ${ms(latency.medianMs)}, p90 ${ms(latency.p90Ms)} over ${latency.plays} plays (${latency.unanswered} unanswered; answered only: median ${ms(latency.answeredMedianMs)}, p90 ${ms(latency.answeredP90Ms)})`,
  lastAnswerPerSession: lastAnswerPerSession(plays).map((l) => `${l.target}: ${l.fixture} (play ${l.play}) ${l.answered ? 'answered' : 'NOT answered'}`),
};
console.log(JSON.stringify(summary, null, 1));
for (const p of single.filter((x) => !x.correctSession)) {
  const s = p.segments[0];
  console.log(`  WRONG SESSION ${p.fixture.id} (play ${p.play.index}): answered ${s?.answered}; wrong rows ${s?.wrongRows.map((r) => `${r.sourceLanguage}->${r.targetLanguage} "${r.original.slice(0, 20)}" => "${r.translation.slice(0, 40)}"`).join(' | ') || 'none'}`);
}
for (const p of plays.filter((x) => x.silence && !x.silence.ok)) {
  console.log(`  SILENCE ${p.fixture.id} (play ${p.play.index}): ${p.silence?.rows.map((r) => `"${r.original.slice(0, 20)}" => "${r.translation.slice(0, 40)}"`).join(' | ')}; speech audio ${p.silence?.audioMs} ms`);
}
for (const p of plays.filter((x) => x.dialogue && !x.dialogue.ok)) console.log(`  DIALOGUE ${p.fixture.id}: ${JSON.stringify(p.dialogue)}`);
for (const s of segments.filter((x) => !x.pass)) console.log(`  FAIL ${s.fixture}#${s.segment} (play ${s.play}) | ${s.candidate.slice(0, 70)}`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ summary, segments }, null, 1));
