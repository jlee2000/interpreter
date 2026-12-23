// Research probe: generateContent calls for the Standard engine, text and image paths, and error shapes.
// Usage: node scripts/research/standard-probe.mjs [audio|image|text|errors|all]
// Writes docs/experiments/standard-<name>.json. The key is loaded from .env and never printed.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel, ApiError } from '@google/genai';

const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.error('GEMINI_API_KEY is missing from .env');
  process.exit(2);
}
const scrub = (v) => String(v).split(key).join('[key]');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const EXP = path.join(ROOT, 'docs/experiments');
const AUDIO = path.join(EXP, 'audio');
const ai = new GoogleGenAI({ apiKey: key, httpOptions: { apiVersion: 'v1beta' } });

const utteranceSchema = {
  type: 'object',
  properties: {
    detectedLanguage: { type: 'string', enum: ['ja', 'en', 'none'], description: "'none' when there is no intelligible speech" },
    transcript: { type: 'string', description: 'Verbatim transcript in the original language; empty when there is no speech' },
    translation: { type: 'string', description: 'Translation into the other language (ja->en, en->ja); empty when there is no speech' },
    reading: { type: ['string', 'null'], description: 'Romaji reading of the Japanese side, or null' },
  },
  required: ['detectedLanguage', 'transcript', 'translation', 'reading'],
};

async function timed(label, fn) {
  const t = Date.now();
  try {
    const res = await fn();
    const ms = Date.now() - t;
    return {
      label,
      ms,
      text: res.text,
      finishReason: res.candidates?.[0]?.finishReason,
      promptFeedback: res.promptFeedback,
      usage: res.usageMetadata,
      modelVersion: res.modelVersion,
    };
  } catch (e) {
    return { label, ms: Date.now() - t, error: describeError(e) };
  }
}

function describeError(e) {
  return {
    class: e?.constructor?.name,
    isApiError: e instanceof ApiError,
    status: e?.status,
    message: scrub(e?.message ?? e).slice(0, 2000),
  };
}

function silenceWav(file, seconds) {
  const n = seconds * 16000;
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  fs.writeFileSync(file, b);
}

async function audio() {
  const silence = path.join(AUDIO, 'silence3s.wav');
  if (!fs.existsSync(silence)) silenceWav(silence, 3);
  const prompt =
    'You are an interpreter between Japanese and English. Listen to the audio. If it contains speech, detect whether it is Japanese (ja) or English (en), transcribe it verbatim, and translate it into the other language. If there is no intelligible speech, return detectedLanguage "none" and empty strings.';
  const out = [];
  const models = [
    ['gemini-3.5-flash-lite', ThinkingLevel.MINIMAL],
    ['gemini-helium', ThinkingLevel.MINIMAL],
  ];
  for (const [model, level] of models) {
    for (const f of ['ja1.wav', 'en1.wav', 'silence3s.wav']) {
      const data = fs.readFileSync(path.join(AUDIO, f)).toString('base64');
      out.push(
        await timed(`${model} ${level} ${f}`, () =>
          ai.models.generateContent({
            model,
            contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data } }, { text: prompt }] }],
            config: {
              responseMimeType: 'application/json',
              responseJsonSchema: utteranceSchema,
              thinkingConfig: { thinkingLevel: level },
            },
          }),
        ),
      );
    }
  }
  return out;
}

async function renderChatPng(file) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 420 }, deviceScaleFactor: 2 });
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    body{font-family:-apple-system,'Hiragino Sans',sans-serif;background:#fff;margin:0;padding:16px}
    .b{max-width:70%;padding:10px 14px;border-radius:18px;margin:8px 0;font-size:16px;line-height:1.35;clear:both}
    .l{background:#e9e9eb;float:left}.r{background:#34c759;color:#fff;float:right}</style>
    <div class="b l">明日の飲み会、何時からだっけ？</div>
    <div class="b r">7時からだよ！駅前の居酒屋ね</div>
    <div class="b l">了解〜ちょっと遅れるかも🙏</div>
    <div class="b r">大丈夫、先に始めてるね</div>`);
  await page.screenshot({ path: file });
  await browser.close();
}

async function image() {
  const png = path.join(EXP, 'chat-sample.png');
  await renderChatPng(png);
  const data = fs.readFileSync(png).toString('base64');
  const schema = {
    type: 'object',
    properties: {
      gist: { type: 'string' },
      messages: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            side: { type: 'string', enum: ['them', 'me'] },
            original: { type: 'string' },
            translation: { type: 'string' },
            note: { type: ['string', 'null'] },
          },
          required: ['side', 'original', 'translation', 'note'],
        },
      },
    },
    required: ['gist', 'messages'],
  };
  const prompt =
    'This is a chat screenshot. Left-side bubbles are "them", right-side bubbles are "me". Return a one-sentence English gist, then every message in order with its side, the original text exactly as shown, an English translation, and a short note only where tone or slang changes the meaning (else null).';
  const out = [];
  for (const [model, level] of [
    ['gemini-helium', ThinkingLevel.MINIMAL],
    ['gemini-helium', ThinkingLevel.LOW],
    ['gemini-3.5-flash-lite', ThinkingLevel.MINIMAL],
  ]) {
    out.push(
      await timed(`${model} ${level} chat-sample.png`, () =>
        ai.models.generateContent({
          model,
          contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/png', data } }, { text: prompt }] }],
          config: { responseMimeType: 'application/json', responseJsonSchema: schema, thinkingConfig: { thinkingLevel: level } },
        }),
      ),
    );
  }
  return out;
}

async function text() {
  const schema = {
    type: 'object',
    properties: {
      translation: { type: 'string' },
      register: { type: 'string', enum: ['casual', 'polite', 'formal'] },
    },
    required: ['translation', 'register'],
  };
  const out = [];
  for (const [model, level] of [
    ['gemini-3.5-flash-lite', ThinkingLevel.MINIMAL],
    ['gemini-helium', ThinkingLevel.MINIMAL],
    ['gemini-helium', ThinkingLevel.LOW],
  ]) {
    out.push(
      await timed(`${model} ${level} text`, () =>
        ai.models.generateContent({
          model,
          contents: 'Translate into polite Japanese and classify the register you used: "Thanks for yesterday, see you next week!"',
          config: { responseMimeType: 'application/json', responseJsonSchema: schema, thinkingConfig: { thinkingLevel: level } },
        }),
      ),
    );
  }
  return out;
}

async function errors() {
  const out = [];
  const fake = new GoogleGenAI({ apiKey: 'fake-key-for-error-test', httpOptions: { apiVersion: 'v1beta' } });
  out.push(await timed('bad key generateContent', () => fake.models.generateContent({ model: 'gemini-3.5-flash-lite', contents: 'hi' })));
  // Raw body for the same bad-key call.
  const t = Date.now();
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': 'fake-key-for-error-test' },
    body: JSON.stringify({ contents: [{ parts: [{ text: 'hi' }] }] }),
  });
  out.push({ label: 'bad key raw fetch', ms: Date.now() - t, status: r.status, cors: r.headers.get('access-control-allow-origin'), body: await r.text() });
  out.push(await timed('model not found', () => ai.models.generateContent({ model: 'gemini-no-such-model', contents: 'hi' })));
  out.push(await timed('live model on generateContent', () => ai.models.generateContent({ model: 'gemini-4-live-translate', contents: 'hi' })));
  out.push(
    await timed('thinkingLevel unsupported (minimal on neon)', () =>
      ai.models.generateContent({ model: 'gemini-4-neon', contents: 'hi', config: { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } } }),
    ),
  );
  // CORS preflight as a browser would send it from the Pages origin.
  const pre = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent', {
    method: 'OPTIONS',
    headers: {
      origin: 'https://example.github.io',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'content-type,x-goog-api-key,x-goog-api-client',
    },
  });
  out.push({
    label: 'CORS preflight',
    status: pre.status,
    allowOrigin: pre.headers.get('access-control-allow-origin'),
    allowHeaders: pre.headers.get('access-control-allow-headers'),
    allowMethods: pre.headers.get('access-control-allow-methods'),
  });
  return out;
}

const which = process.argv[2] ?? 'all';
const tasks = { audio, image, text, errors };
for (const name of which === 'all' ? Object.keys(tasks) : [which]) {
  const res = await tasks[name]();
  const file = path.join(EXP, `standard-${name}.json`);
  fs.writeFileSync(file, scrub(JSON.stringify({ date: new Date().toISOString(), results: res }, null, 2)));
  console.log(`== ${name}`);
  for (const r of res) console.log(scrub(JSON.stringify(r)).slice(0, 900));
}
