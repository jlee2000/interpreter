/**
 * Replay a recording of Live server messages through the coordinator, offline.
 *
 *   npx tsx scripts/live/replay.ts <recording.jsonl> [--home en] [--partner ja] [--mode two-way|listen] [--json]
 *
 * Recordings: tests/.cache/live/*.jsonl (written by AT-5 and scripts/live/probe.ts) or the
 * research logs in docs/experiments/live-*.jsonl. Prints each row with when it began, its
 * direction, the original, the translation and how much translated audio it kept.
 */
import { loadRecording, replay } from './recording';

const args = process.argv.slice(2);
const file = args.find((arg) => !arg.startsWith('--') && !/^(en|ja|ko|two-way|listen)$/.test(arg));
const option = (name: string, fallback: string) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? (args[index + 1] ?? fallback) : fallback;
};
if (!file) {
  console.error('usage: npx tsx scripts/live/replay.ts <recording.jsonl> [--home en] [--partner ja] [--mode two-way|listen] [--json]');
  process.exit(2);
}

const result = replay(loadRecording(file), {
  home: option('home', 'en'),
  partner: option('partner', 'ja'),
  mode: option('mode', 'two-way') === 'listen' ? 'listen' : 'two-way',
});

if (args.includes('--json')) {
  console.log(JSON.stringify({ rows: result.rows, audio: result.audio }, null, 2));
} else {
  const marks = result.marks
    .filter((mark) => /start/.test(mark.event))
    .map((mark) => ({ t: mark.t, what: String(mark.what ?? mark.id ?? mark.event) }));
  const events = [
    ...marks.map((mark) => ({ t: mark.t, line: `---- ${mark.what}` })),
    ...result.rows.map((row) => {
      const audio = result.audio[row.id];
      const sound = audio ? ` [audio ${audio.seconds.toFixed(1)} s from ${(audio.firstT / 1000).toFixed(1)}]` : '';
      return {
        t: row.at,
        line: `${(row.at / 1000).toFixed(1).padStart(6)} s ${row.id} ${row.sourceLanguage}->${row.targetLanguage}${row.final ? '' : ' (open)'}${sound}\n           ${row.original}\n        => ${row.translation}`,
      };
    }),
  ].sort((a, b) => a.t - b.t);
  for (const event of events) console.log(event.line);
  console.log(`\n${result.rows.length} rows`);
}
