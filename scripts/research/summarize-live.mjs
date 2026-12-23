// Condense a live-probe JSON-lines log into a readable timeline.
// Usage: node scripts/research/summarize-live.mjs docs/experiments/live-e1.jsonl
import fs from 'node:fs';

const file = process.argv[2];
const compact = process.argv.includes('--compact');
const skipped = {};
const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const out = [];
const audioRun = {}; // session -> {start, end, n, bytes}

function flush(s) {
  const r = audioRun[s];
  if (r) {
    out.push(`${String(r.start).padStart(6)}-${r.end} ${s} AUDIO x${r.n} ${r.bytes}B (~${Math.round(r.bytes / 48)}ms@24k) maxRms=${r.rms} peak=${r.peak} mime=${r.mime}`);
    delete audioRun[s];
  }
}

for (const r of lines) {
  if (r.meta) continue;
  const s = r.s;
  if (r.dir === 'recv') {
    const m = r.msg;
    const sc = m.serverContent;
    const parts = sc?.modelTurn?.parts ?? [];
    const audio = parts.filter((p) => p.inlineData);
    const other = { ...m };
    if (audio.length && sc && Object.keys(sc).length === 1) {
      const run = audioRun[s] ?? (audioRun[s] = { start: r.t, end: r.t, n: 0, bytes: 0, rms: 0, peak: 0 });
      run.end = r.t;
      run.mime = audio[0].inlineData.mimeType;
      for (const p of audio) {
        run.rms = Math.max(run.rms, p.inlineData.rms ?? 0);
        run.peak = Math.max(run.peak, p.inlineData.peak ?? 0);
      }
      run.n += audio.length;
      run.bytes += audio.reduce((a, p) => a + p.inlineData.bytes, 0);
      continue;
    }
    if (compact) {
      const keys = Object.keys(m);
      const scKeys = sc ? Object.keys(sc) : [];
      const emptySc = sc && scKeys.length === 0;
      const textless =
        sc && scKeys.length === 1 && (scKeys[0] === 'inputTranscription' || scKeys[0] === 'outputTranscription') && !sc[scKeys[0]].text;
      if (m.sessionResumptionUpdate || (keys.length === 1 && (emptySc || textless)) || (m.usageMetadata && emptySc)) {
        const tag = m.sessionResumptionUpdate ? 'resumptionUpdate' : m.usageMetadata ? 'usageMetadata' : textless ? `${scKeys[0]}(no text, ${sc[scKeys[0]].languageCode})` : 'emptyServerContent';
        skipped[tag] = (skipped[tag] ?? 0) + 1;
        continue;
      }
    }
    flush(s);
    if (audio.length) other.serverContent = { ...sc, modelTurn: `[${audio.length} audio parts ${audio.reduce((a, p) => a + p.inlineData.bytes, 0)}B]` };
    out.push(`${String(r.t).padStart(6)} ${s} RECV ${JSON.stringify(other)}`);
  } else if (r.dir === 'mark' || r.dir === 'event') {
    flush(s);
    const { t, s: _s, dir, ...rest } = r;
    out.push(`${String(t).padStart(6)} ${s} ${dir.toUpperCase()} ${JSON.stringify(rest)}`);
  } else if (r.dir === 'send') {
    flush(s);
    const short = JSON.stringify(r.msg).slice(0, 160);
    out.push(`${String(r.t).padStart(6)} ${s} SEND ${short}`);
  }
}
for (const s of Object.keys(audioRun)) flush(s);
console.log(out.join('\n'));
if (compact) console.log(`skipped: ${JSON.stringify(skipped)}`);
