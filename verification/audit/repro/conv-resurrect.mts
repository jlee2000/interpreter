import type { AppServices, ConversationEngine, EngineEvent } from '../../../src/contracts';
import { createHistoryStore } from '../../../src/features/history/store';
import { createKeyStore, createSettingsStore } from '../../../src/features/settings/stores';
import { HOME_LANGUAGE, PARTNER_LANGUAGES, partnerByCode, DEFAULT_SETTINGS } from '../../../src/config/languages';
import { MODELS } from '../../../src/gemini/models';
import { createConversationController } from '../../../src/features/conversation/controller';

const history = createHistoryStore({ memoryOnly: true });
const settings = createSettingsStore({ storage: null });
settings.set({ ...DEFAULT_SETTINGS, engine: 'standard' });
const keyStore = createKeyStore({ storage: null });
keyStore.set('not-a-real-key');
let emit: (e: EngineEvent) => void = () => undefined;
const engine: ConversationEngine = {
  kind: 'standard',
  start: async () => { emit({ type: 'status', status: 'listening' }); },
  stop: async () => undefined,
  setDirection() {}, setSpeechOutput() {}, endTurn() {},
  onEvent(l) { emit = l; return () => { emit = () => undefined; }; },
};
const services: AppServices = {
  settings, keyStore, history, models: MODELS, home: HOME_LANGUAGE, partners: PARTNER_LANGUAGES,
  partner: () => partnerByCode(settings.get().partnerLanguage),
  gemini: () => { throw new Error('unused'); },
  createEngine: () => engine,
  demo: false,
};
const controller = createConversationController(services, { isOnline: () => true, historyDelayMs: 10 });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
await controller.start();
const row = (n: number) => ({ id: `r${n}`, at: Date.now(), sourceLanguage: 'en', targetLanguage: 'ja', original: `private sentence ${n}`, translation: `訳 ${n}`, final: true });
emit({ type: 'row', row: row(1) });
emit({ type: 'row', row: row(2) });
await wait(50);
console.log('sessions while running:', (await history.list()).length);
// The user opens History (the conversation keeps running in the background) and taps Delete all.
await history.clear();
console.log('after Delete all:', (await history.list()).length);
// One more row arrives in the still-running conversation.
emit({ type: 'row', row: row(3) });
await wait(50);
const list = await history.list();
console.log('after one more row:', list.length);
for (const s of list) console.log(' -', s.title, '| entries:', (await history.get(s.id))?.entries.map((e) => e.type === 'row' ? e.row.original : e.type).join(' / '));
await controller.stop();
