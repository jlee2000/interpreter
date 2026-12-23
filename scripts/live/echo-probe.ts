/**
 * Research probe: does a session produce audio with speech in it for speech already in its
 * own target language, and does the output transcript cover all of the translated audio?
 *
 *   npx tsx scripts/live/echo-probe.ts
 *
 * Streams en-question, ja-question and en-greeting (with gaps) to two raw sessions (targets
 * en and ja), saves each session's output audio in time windows as WAV under
 * tests/.cache/live/echo/, and transcribes each window with the text model. The key comes
 * from .env and is never printed.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createSdkTransport, MODELS } from '../../src/gemini';
import { peakOf } from '../../src/live/pcm';
import { openLiveSession, type LiveSession } from '../../src/live/session';
import { loadAudioManifest, readFixture, wavSamples } from '../../tests/lib/at';
import { CACHE_ROOT } from '../../tests/lib/cache';
import { getApiKey, scrub } from '../../tests/lib/env';
import { recordUsage } from '../../tests/lib/usage';

const key = getApiKey();
if (!key) throw new Error('GEMINI_API_KEY missing');
const OUT = resolve(CACHE_ROOT, 'live', 'echo');
mkdirSync(OUT, { recursive: true });
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, Math.max(0, ms)));
const manifest = loadAudioManifest();
const fixture = (id: string) => {
  const f = manifest.fixtures.find((x) => x.id === id);
  if (!f) throw new Error(id);
  return wavSamples(readFixture(`audio/${f.file}`));
};
const plan: Array<{ id: string; samples: Int16Array }> = [
  { id: 'gap', samples: new Int16Array(16000) },
  { id: 'en-question', samples: fixture('en-question') },
  { id: 'gap', samples: new Int16Array(16000 * 5) },
  { id: 'ja-question', samples: fixture('ja-question') },
  { id: 'gap', samples: new Int16Array(16000 * 5) },
  { id: 'en-greeting', samples: fixture('en-greeting') },
  { id: 'gap', samples: new Int16Array(16000 * 6) },
];

interface Captured {
  t: number;
  samples: Int16Array;
}
const audio: Record<string, Captured[]> = { en: [], ja: [] };
const texts: Array<{ t: number; target: string; kind: string; lang: string; text: string }> = [];
let t0 = 0;
const sessions: LiveSession[] = [];
const opened = Date.now();
await Promise.all(
  ['en', 'ja'].map(
    (target) =>
      new Promise<void>((ready, fail) => {
        const session = openLiveSession({ apiKey: key, model: MODELS.liveTranslate, apiVersion: MODELS.apiVersion, targetLanguage: target });
        sessions.push(session);
        session.onEvent((event) => {
          const t = Date.now() - t0;
          if (event.type === 'opened') ready();
          if (event.type === 'closed') fail(new Error(`closed ${event.code} ${event.reason}`));
          if (event.type === 'audio') audio[target]?.push({ t, samples: event.samples });
          if (event.type === 'input' || event.type === 'output') {
            texts.push({ t, target, kind: event.type, lang: event.languageCode, text: event.text });
          }
        });
      }),
  ),
);
t0 = Date.now();
const windows: Array<{ id: string; start: number; end: number }> = [];
let n = 0;
for (const item of plan) {
  const start = n * 100;
  for (let off = 0; off < item.samples.length; off += 1600) {
    const frame = new Int16Array(1600);
    frame.set(item.samples.subarray(off, off + 1600));
    await sleep(t0 + n * 100 - Date.now());
    for (const s of sessions) s.sendAudio(frame);
    n++;
  }
  windows.push({ id: item.id, start, end: n * 100 });
}
for (const s of sessions) s.close(1000);
const seconds = (Date.now() - opened) / 1000;
recordUsage({ kind: 'live', at: new Date().toISOString(), model: MODELS.liveTranslate, sessions: 2, seconds: Math.round(seconds), source: 'live-echo-probe' });

function wav(samples: Int16Array, rate: number): Uint8Array {
  const header = new DataView(new ArrayBuffer(44));
  const write = (o: number, s: string) => [...s].forEach((c, i) => header.setUint8(o + i, c.charCodeAt(0)));
  write(0, 'RIFF');
  header.setUint32(4, 36 + samples.byteLength, true);
  write(8, 'WAVEfmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  write(36, 'data');
  header.setUint32(40, samples.byteLength, true);
  const out = new Uint8Array(44 + samples.byteLength);
  out.set(new Uint8Array(header.buffer), 0);
  out.set(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), 44);
  return out;
}

const transport = createSdkTransport(key, MODELS);
const report: unknown[] = [];
for (const target of ['en', 'ja']) {
  // Cut the session's audio into stretches with speech (gaps of 1 s or more split them).
  const parts = audio[target] ?? [];
  const stretches: Captured[][] = [];
  let current: Captured[] = [];
  let lastLoud = -Infinity;
  for (const part of parts) {
    const loud = peakOf(part.samples) > 500;
    if (loud) {
      if (part.t - lastLoud > 1000 && current.length) {
        stretches.push(current);
        current = [];
      }
      current.push(part);
      lastLoud = part.t;
    } else if (current.length && part.t - lastLoud < 750) current.push(part);
  }
  if (current.length) stretches.push(current);
  for (const [i, stretch] of stretches.entries()) {
    const total = stretch.reduce((sum, p) => sum + p.samples.length, 0);
    const pcm = new Int16Array(total);
    let off = 0;
    for (const p of stretch) {
      pcm.set(p.samples, off);
      off += p.samples.length;
    }
    const bytes = wav(pcm, 24000);
    writeFileSync(resolve(OUT, `${target}-${i}.wav`), bytes);
    const response = await transport.generate({
      model: MODELS.text,
      parts: [
        { inlineData: { mimeType: 'audio/wav', data: Buffer.from(bytes).toString('base64') } },
        { text: 'Transcribe this audio exactly, in the language spoken. Then on a new line write LANGUAGE: and the language code.' },
      ],
      ...(MODELS.thinking.text ? { thinking: MODELS.thinking.text } : {}),
    });
    const from = stretch[0]?.t ?? 0;
    const to = (stretch[stretch.length - 1]?.t ?? 0) + 250;
    const during = windows.filter((w) => w.id !== 'gap' && w.start < to && w.end > from - 3000).map((w) => w.id);
    report.push({ target, stretch: i, fromMs: from, toMs: to, seconds: total / 24000, near: during, transcript: response.text.trim() });
  }
}
writeFileSync(resolve(OUT, 'report.json'), JSON.stringify({ windows, texts, report }, null, 1));
console.log(scrub(JSON.stringify({ windows, report }, null, 1)));
for (const t of texts) console.log(`${(t.t / 1000).toFixed(2)} ${t.target} ${t.kind} ${t.lang} ${JSON.stringify(t.text)}`);
console.log(`streamed ${seconds.toFixed(1)} s`);
