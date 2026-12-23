// Research probe: stream WAV files to one or more Live translation sessions in real time
// over a raw WebSocket and log every server message as JSON lines.
// Usage: node scripts/research/live-probe.mjs <scenario-name>
// Scenarios are defined at the bottom of this file. The key is loaded from .env and never printed.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';

const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.error('GEMINI_API_KEY is missing from .env');
  process.exit(2);
}
const scrub = (v) => String(v).split(key).join('[key]');

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const AUDIO = path.join(ROOT, 'docs/experiments/audio');
const LOGDIR = path.join(ROOT, 'docs/experiments');
const MODEL = process.env.LIVE_MODEL || 'gemini-4-live-translate';
const URL_ = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${key}`;
const CHUNK = 3200; // 100 ms of 16 kHz 16-bit mono
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Return the PCM payload of a WAV file by walking its RIFF chunks (afconvert puts data at 4096, not 44). */
export function wavPcm(file) {
  const buf = fs.readFileSync(file);
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`not a WAV: ${file}`);
  let off = 12;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'data') return buf.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size % 2);
  }
  throw new Error(`no data chunk: ${file}`);
}

/** Replace audio payloads with their byte length so logs stay small. */
function sanitize(msg) {
  return JSON.parse(
    JSON.stringify(msg, (k, v) => {
      if (k === 'inlineData' && v && typeof v.data === 'string') {
        const b = Buffer.from(v.data, 'base64');
        let sum = 0;
        let peak = 0;
        const n = Math.floor(b.length / 2);
        for (let i = 0; i < n; i++) {
          const s = b.readInt16LE(i * 2);
          sum += s * s;
          if (Math.abs(s) > peak) peak = Math.abs(s);
        }
        return { mimeType: v.mimeType, bytes: b.length, rms: Math.round(Math.sqrt(sum / Math.max(1, n))), peak };
      }
      return v;
    }),
  );
}

class Probe {
  constructor(label, target, logStream, t0) {
    Object.assign(this, { label, target, logStream, t0 });
    this.ws = null;
    this.firsts = {};
    this.closed = null;
  }
  log(dir, msg) {
    const rec = { t: Date.now() - this.t0, s: this.label, dir, ...msg };
    this.logStream.write(JSON.stringify(rec) + '\n');
  }
  connect() {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      this.ws = new WebSocket(URL_);
      this.closed = null;
      this.ws.on('unexpected-response', (_q, res) => {
        this.log('event', { event: 'handshake-failed', status: res.statusCode });
        reject(new Error(`handshake HTTP ${res.statusCode}`));
      });
      this.ws.on('open', () => {
        this.log('event', { event: 'open', ms: Date.now() - started });
        const setup = {
          setup: {
            model: `models/${MODEL}`,
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            generationConfig: {
              responseModalities: ['AUDIO'],
              translationConfig: { targetLanguageCode: this.target, echoTargetLanguage: false },
            },
          },
        };
        this.log('send', { msg: setup });
        this.ws.send(JSON.stringify(setup));
      });
      this.ws.on('message', (data) => {
        let msg;
        try {
          msg = JSON.parse(data.toString());
        } catch {
          this.log('recv-raw', { text: scrub(data.toString()).slice(0, 500) });
          return;
        }
        this.log('recv', { msg: sanitize(msg) });
        if (process.env.SAVE_AUDIO) {
          for (const p of msg.serverContent?.modelTurn?.parts ?? []) {
            if (p.inlineData?.data) (this.audio ??= []).push({ t: Date.now() - this.t0, buf: Buffer.from(p.inlineData.data, 'base64') });
          }
        }
        if (msg.setupComplete) {
          this.log('event', { event: 'setupComplete', ms: Date.now() - started });
          resolve(Date.now() - started);
        }
        this.onMessage?.(msg);
      });
      this.ws.on('close', (code, reason) => {
        this.closed = { code, reason: scrub(reason.toString()) };
        this.log('event', { event: 'close', code, reason: scrub(reason.toString()) });
        reject(new Error(`closed ${code} ${scrub(reason.toString())}`));
      });
      this.ws.on('error', (err) => this.log('event', { event: 'error', message: scrub(err.message) }));
    });
  }
  sendPcm(chunk) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify({ realtimeInput: { audio: { data: chunk.toString('base64'), mimeType: 'audio/pcm;rate=16000' } } }));
    return true;
  }
  sendJson(obj) {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.log('send', { msg: obj });
    this.ws.send(JSON.stringify(obj));
    return true;
  }
}

/** Run steps against all probes in lockstep, in real time. */
async function runSteps(probes, steps, mark) {
  for (const step of steps) {
    if (step.wav || step.silence) {
      const pcm = step.wav ? wavPcm(path.join(AUDIO, step.wav)) : Buffer.alloc(Math.round((step.silence / 1000) * 32000));
      const what = step.wav ?? `silence ${step.silence}ms`;
      mark('stream-start', { what, bytes: pcm.length });
      const startAt = Date.now();
      let n = 0;
      for (let off = 0; off < pcm.length; off += CHUNK) {
        const chunk = pcm.subarray(off, Math.min(off + CHUNK, pcm.length));
        for (const p of probes) p.sendPcm(chunk);
        n++;
        const due = startAt + n * 100;
        await sleep(Math.max(0, due - Date.now()));
      }
      mark('stream-end', { what, chunks: n });
    } else if (step.pause) {
      mark('pause-start', { ms: step.pause });
      await sleep(step.pause);
      mark('pause-end', {});
    } else if (step.streamEnd) {
      for (const p of probes) p.sendJson({ realtimeInput: { audioStreamEnd: true } });
      mark('audioStreamEnd', {});
    } else if (step.close) {
      for (const p of probes) {
        p.log('event', { event: 'client-close-request', code: step.close });
        p.ws.close(step.close, 'probe close');
      }
      await sleep(300);
    } else if (step.terminate) {
      for (const p of probes) {
        p.log('event', { event: 'client-terminate' });
        p.ws.terminate();
      }
      await sleep(100);
    } else if (step.reconnect) {
      for (const p of probes) {
        const t = Date.now();
        try {
          const ms = await p.connect();
          p.log('event', { event: 'reconnected', totalMs: Date.now() - t, setupMs: ms });
        } catch (e) {
          p.log('event', { event: 'reconnect-failed', message: scrub(e.message) });
        }
      }
    }
  }
}

const SCENARIOS = {
  // E1: speech already in the session's target language, echoTargetLanguage false, two utterances each.
  e1: { sessions: { en: 'en', ja: 'ja' }, steps: { en: ['en1.wav', 4000, 'en2.wav', 5000], ja: ['ja1.wav', 4000, 'ja2.wav', 5000] } },
  // E2: cross-language speech.
  e2: { sessions: { en: 'en', ja: 'ja' }, steps: { en: ['ja1.wav', 5000, 'ja2.wav', 6000], ja: ['en1.wav', 5000, 'en2.wav', 6000] } },
  // E3: two sessions fed the same alternating dialogue with 1 s gaps.
  e3: { sessions: { en: 'en', ja: 'ja' }, shared: ['ja1.wav', 1000, 'en1.wav', 1000, 'ja2.wav', 1000, 'en2.wav', 6000] },
  // E4: silence only.
  e4: { sessions: { en: 'en', ja: 'ja' }, shared: [10000, 3000] },
  // E5a: speech, then 8 s with no frames at all, then speech, then trailing silence.
  e5a: { sessions: { en: 'en' }, shared: ['ja1.wav', { pause: 8000 }, 'ja2.wav', { pause: 8000 }, 3000] },
  // E5b: speech, audioStreamEnd, 8 s with no frames, speech, audioStreamEnd, wait.
  e5b: { sessions: { en: 'en' }, shared: ['ja1.wav', { streamEnd: true }, { pause: 8000 }, 'ja2.wav', { streamEnd: true }, { pause: 8000 }] },
  // E6: normal close code, then forced close mid-stream and reconnect.
  e6: {
    sessions: { en: 'en' },
    shared: ['ja1.wav', 3000, { close: 1000 }, { reconnect: true }, 'ja2.wav', 4000, { terminate: true }, { reconnect: true }, 'en1.wav', 'ja1.wav', 4000, { close: 1000 }],
  },
};

function toSteps(list) {
  return list.map((x) => (typeof x === 'string' ? { wav: x } : typeof x === 'number' ? { silence: x } : x));
}

async function main() {
  const name = process.argv[2];
  const sc = SCENARIOS[name];
  if (!sc) throw new Error(`unknown scenario ${name}; one of ${Object.keys(SCENARIOS).join(', ')}`);
  const suffix = process.argv[3] ? `-${process.argv[3]}` : '';
  const logFile = path.join(LOGDIR, `live-${name}${suffix}.jsonl`);
  const out = fs.createWriteStream(logFile);
  const t0 = Date.now();
  out.write(JSON.stringify({ t: 0, meta: { scenario: name, model: MODEL, date: new Date().toISOString(), sc } }) + '\n');
  const probes = Object.entries(sc.sessions).map(([label, target]) => new Probe(label, target, out, t0));
  await Promise.all(probes.map((p) => p.connect()));
  const markFor = (ps) => (event, extra) => ps.forEach((p) => p.log('mark', { event, ...extra }));
  if (sc.shared) {
    await runSteps(probes, toSteps(sc.shared), markFor(probes));
  } else {
    await Promise.all(probes.map((p) => runSteps([p], toSteps(sc.steps[p.label]), markFor([p]))));
  }
  for (const p of probes) {
    if (p.ws?.readyState === WebSocket.OPEN) {
      p.log('event', { event: 'client-close-request', code: 1000 });
      p.ws.close(1000, 'done');
    }
  }
  await sleep(1500);
  out.end();
  // SAVE_AUDIO=<dir>: write each session's received audio parts, in order, as one 24 kHz WAV (for listening or transcribing).
  if (process.env.SAVE_AUDIO) {
    for (const p of probes) {
      const pcm = Buffer.concat((p.audio ?? []).map((a) => a.buf));
      const h = Buffer.alloc(44);
      h.write('RIFF', 0);
      h.writeUInt32LE(36 + pcm.length, 4);
      h.write('WAVEfmt ', 8);
      h.writeUInt32LE(16, 16);
      h.writeUInt16LE(1, 20);
      h.writeUInt16LE(1, 22);
      h.writeUInt32LE(24000, 24);
      h.writeUInt32LE(48000, 28);
      h.writeUInt16LE(2, 32);
      h.writeUInt16LE(16, 34);
      h.write('data', 36);
      h.writeUInt32LE(pcm.length, 40);
      const f = path.join(process.env.SAVE_AUDIO, `out-${name}${suffix}-${p.label}.wav`);
      fs.writeFileSync(f, Buffer.concat([h, pcm]));
      console.log(`audio ${f} ${(pcm.length / 48000).toFixed(1)} s`);
    }
  }
  console.log(`wrote ${path.relative(ROOT, logFile)} in ${Date.now() - t0} ms`);
  process.exit(0);
}

main().catch((e) => {
  console.error(`probe failed: ${scrub(e.message)}`);
  process.exit(1);
});
