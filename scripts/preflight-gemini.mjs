// Preflight: prove this key can reach Gemini for text and for Live translation.
// Usage: node scripts/preflight-gemini.mjs [list|text <model>|live <model>] [apiVersion]
// The key is loaded from .env and is never printed.
import 'dotenv/config';
import { GoogleGenAI, Modality } from '@google/genai';

const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.error('GEMINI_API_KEY is missing from .env');
  process.exit(2);
}

/** Remove the key from any string before it is printed. */
const scrub = (value) => String(value).split(key).join('[key]');

const [mode = 'list', model, apiVersion] = process.argv.slice(2);
const ai = new GoogleGenAI({ apiKey: key, ...(apiVersion ? { httpOptions: { apiVersion } } : {}) });

async function listModels() {
  const pager = await ai.models.list({ config: { pageSize: 200 } });
  const rows = [];
  for await (const m of pager) {
    rows.push(`${m.name}\t${(m.supportedActions ?? []).join(',')}`);
  }
  console.log(rows.join('\n'));
}

async function textCall(modelId) {
  const started = Date.now();
  const res = await ai.models.generateContent({
    model: modelId,
    contents: 'Translate to English and reply with the translation only: こんにちは、元気ですか？',
  });
  console.log(`TEXT OK model=${modelId} ms=${Date.now() - started} text=${JSON.stringify(res.text)}`);
}

async function liveCall(modelId) {
  const started = Date.now();
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for setupComplete')), 20000);
    let session;
    ai.live
      .connect({
        model: modelId,
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          translationConfig: { targetLanguageCode: 'en', echoTargetLanguage: false },
        },
        callbacks: {
          onopen: () => console.log(`LIVE socket open ms=${Date.now() - started}`),
          onmessage: (msg) => {
            if (msg.setupComplete) {
              console.log(`LIVE OK model=${modelId} setupComplete ms=${Date.now() - started}`);
              clearTimeout(timer);
              session?.close();
              resolve();
            }
          },
          onerror: (e) => {
            clearTimeout(timer);
            reject(new Error(`socket error: ${e?.message ?? e}`));
          },
          onclose: (e) => {
            console.log(`LIVE socket closed code=${e?.code} reason=${JSON.stringify(scrub(e?.reason ?? ''))}`);
            clearTimeout(timer);
            reject(new Error(`closed before setupComplete: code=${e?.code} ${scrub(e?.reason ?? '')}`));
          },
        },
      })
      .then((s) => {
        session = s;
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

try {
  if (mode === 'list') await listModels();
  else if (mode === 'text') await textCall(model);
  else if (mode === 'live') await liveCall(model);
  else throw new Error(`unknown mode ${mode}`);
  process.exit(0);
} catch (err) {
  console.error(`PREFLIGHT ${mode.toUpperCase()} FAILED: ${scrub(err?.message ?? err)}`);
  process.exit(1);
}
