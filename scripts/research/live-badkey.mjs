// Research probe: what a Live WebSocket does with an invalid key and with an invalid target language.
// Usage: node scripts/research/live-badkey.mjs. The real key is loaded from .env only for the second case.
import 'dotenv/config';
import WebSocket from 'ws';

const real = process.env.GEMINI_API_KEY;
const scrub = (v) => String(v).split(real).join('[key]');
const base = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=';

function probe(label, key, target) {
  return new Promise((resolve) => {
    const t = Date.now();
    const ws = new WebSocket(base + key);
    ws.on('unexpected-response', (_q, res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ label, handshakeStatus: res.statusCode, body: scrub(body).slice(0, 300), ms: Date.now() - t }));
    });
    ws.on('open', () =>
      ws.send(JSON.stringify({ setup: { model: 'models/gemini-4-live-translate', generationConfig: { responseModalities: ['AUDIO'], translationConfig: { targetLanguageCode: target, echoTargetLanguage: false } } } })),
    );
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString());
      if (m.setupComplete) {
        ws.close(1000);
      }
    });
    ws.on('close', (code, reason) => resolve({ label, closeCode: code, reason: scrub(reason.toString()), ms: Date.now() - t }));
    ws.on('error', () => {}); // the close handler reports the outcome
  });
}
console.log(JSON.stringify(await probe('fake key', 'fake-key-for-error-test', 'en')));
console.log(JSON.stringify(await probe('invalid target language', real, 'xx-NOTALANG')));
process.exit(0);
