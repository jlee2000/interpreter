// Preflight diagnostic: open the Live WebSocket directly and show the handshake result.
// Usage: node scripts/preflight-live-raw.mjs <model> [apiVersion]
// The key is loaded from .env and is never printed.
import 'dotenv/config';
import WebSocket from 'ws';

const key = process.env.GEMINI_API_KEY;
if (!key) {
  console.error('GEMINI_API_KEY is missing from .env');
  process.exit(2);
}
const scrub = (value) => String(value).split(key).join('[key]');
const [model = 'gemini-4-live-translate', apiVersion = 'v1beta'] = process.argv.slice(2);
const host = 'generativelanguage.googleapis.com';
const path = `/ws/google.ai.generativelanguage.${apiVersion}.GenerativeService.BidiGenerateContent`;
console.log(`connecting wss://${host}${path}?key=[key] model=${model}`);

const ws = new WebSocket(`wss://${host}${path}?key=${key}`);
const timer = setTimeout(() => {
  console.log('RAW LIVE FAILED: timeout');
  process.exit(1);
}, 20000);

ws.on('unexpected-response', (_req, res) => {
  let body = '';
  res.on('data', (d) => (body += d));
  res.on('end', () => {
    console.log(`RAW LIVE FAILED: handshake HTTP ${res.statusCode} ${res.statusMessage}`);
    console.log(`headers: ${scrub(JSON.stringify({ 'content-type': res.headers['content-type'], server: res.headers.server }))}`);
    console.log(`body: ${scrub(body).slice(0, 1500)}`);
    clearTimeout(timer);
    process.exit(1);
  });
});
ws.on('open', () => {
  console.log('socket open, sending setup');
  ws.send(
    JSON.stringify({
      setup: {
        model: `models/${model}`,
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        generationConfig: {
          responseModalities: ['AUDIO'],
          translationConfig: { targetLanguageCode: 'en', echoTargetLanguage: false },
        },
      },
    }),
  );
});
ws.on('message', (data) => {
  const msg = JSON.parse(data.toString());
  console.log(`message keys: ${Object.keys(msg).join(',')}`);
  if (msg.setupComplete) {
    console.log(`RAW LIVE OK model=${model} apiVersion=${apiVersion}`);
    clearTimeout(timer);
    ws.close();
    process.exit(0);
  }
});
ws.on('close', (code, reason) => {
  console.log(`socket closed code=${code} reason=${JSON.stringify(scrub(reason.toString()))}`);
  clearTimeout(timer);
  process.exit(1);
});
ws.on('error', (err) => console.log(`socket error: ${scrub(err.message)}`));
