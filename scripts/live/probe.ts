/**
 * A short real Live run for development: streams the named fixtures (with gaps) through the
 * real coordinator in two-way mode, prints the rows, and saves a recording for
 * scripts/live/replay.ts. Usage is logged to tests/.cache/usage.jsonl.
 *
 *   npx tsx scripts/live/probe.ts dialogue-2 gap:3000 ja-question gap:5000 en-question gap:6000
 *
 * The key comes from .env and is never printed.
 */
import { resolve } from 'node:path';
import { MODELS } from '../../src/gemini/models';
import { loadAudioManifest, readFixture, wavSamples } from '../../tests/lib/at';
import { CACHE_ROOT } from '../../tests/lib/cache';
import { getApiKey, scrub } from '../../tests/lib/env';
import { recordUsage } from '../../tests/lib/usage';
import { runLive, silenceItem, type StreamItem } from './harness';

const key = getApiKey();
if (!key) {
  console.error('GEMINI_API_KEY is missing from .env');
  process.exit(2);
}
const manifest = loadAudioManifest();
const items: StreamItem[] = process.argv.slice(2).map((arg) => {
  const gap = /^gap:(\d+)$/.exec(arg);
  if (gap) return silenceItem(Number(gap[1]));
  const fixture = manifest.fixtures.find((f) => f.id === arg);
  if (!fixture) throw new Error(`no fixture ${arg}`);
  return { id: fixture.id, samples: wavSamples(readFixture(`audio/${fixture.file}`)) };
});
if (items.length === 0) {
  console.error('usage: npx tsx scripts/live/probe.ts <fixture-id | gap:ms> ...');
  process.exit(2);
}

const recordTo = resolve(CACHE_ROOT, 'live', `probe-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl`);
const log = await runLive(
  {
    apiKey: key,
    model: MODELS.liveTranslate,
    apiVersion: MODELS.apiVersion,
    home: 'en',
    partner: 'ja',
    recordTo,
    log: (line) => console.log(scrub(line)),
  },
  async (run) => {
    for (const item of items) await run.play(item);
    await run.waitFor(() => false, 2000);
  },
);
recordUsage({ kind: 'live', at: new Date().toISOString(), model: MODELS.liveTranslate, sessions: 2, seconds: Math.round(log.seconds), source: 'live-probe' });

for (const play of log.plays) if (play.id !== 'gap') console.log(`---- ${play.id} ${(play.startT / 1000).toFixed(1)}-${(play.endT / 1000).toFixed(1)} s`);
for (const row of log.rows) {
  const first = row.firstTranslationT === null ? '-' : (row.firstTranslationT / 1000).toFixed(1);
  console.log(`${(row.at / 1000).toFixed(1).padStart(6)} s ${row.sourceLanguage}->${row.targetLanguage} first translation ${first} s${row.final ? '' : ' (open)'}`);
  console.log(`         ${row.original}\n      => ${row.translation}`);
}
const energetic = new Map<string, number>();
for (const audio of log.audio) energetic.set(audio.target, (energetic.get(audio.target) ?? 0) + audio.ms);
console.log(`audio with speech: ${[...energetic].map(([target, ms]) => `${target} ${(ms / 1000).toFixed(1)} s`).join(', ')}`);
console.log(`connect ${log.connectMs} ms, streamed ${log.seconds.toFixed(1)} s, end state ${log.endState}${log.fatal ? `, fatal ${scrub(JSON.stringify(log.fatal))}` : ''}`);
console.log(`recording: ${scrub(recordTo)}`);
