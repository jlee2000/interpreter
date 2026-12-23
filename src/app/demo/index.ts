import type { AppServices, EngineKind } from '../../contracts';
import { GeminiError } from '../../contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES, partnerByCode } from '../../config/languages';
import { MODELS } from '../../gemini';
import { createDemoEngine } from './engine';
import { createDemoGemini, seededLatency } from './gemini';
import { createMemoryHistoryStore, createMemoryKeyStore, createMemorySettingsStore, demoHistory } from './stores';

export interface DemoOptions {
  /** Milliseconds before each fake Gemini call resolves. Default: a repeatable sequence from 300 to 600. */
  latency?: () => number;
  /** Time between scripted conversation rows. Default 2000 ms. */
  rowIntervalMs?: number;
  /** Clock for the seeded history. */
  now?: number;
}

/** The literal key stored in demo mode. It is never sent anywhere: demo mode makes no network calls. */
export const DEMO_KEY = 'demo';

/**
 * Services for demo mode (`?demo=1`): canned Gemini answers, a scripted conversation engine,
 * in-memory settings, key and history. No network, no microphone, no real storage.
 * Like the real container, `gemini()` and `createEngine()` throw `no-key` once the key is cleared.
 */
export function createDemoServices(options: DemoOptions = {}): AppServices {
  const settings = createMemorySettingsStore();
  const keyStore = createMemoryKeyStore(DEMO_KEY);
  const history = createMemoryHistoryStore(demoHistory(options.now));
  const gemini = createDemoGemini({ latency: options.latency ?? seededLatency() });

  const requireKey = () => {
    if (!keyStore.get()) throw new GeminiError('no-key', 'Add your Gemini API key in Settings first.');
  };

  return {
    settings,
    keyStore,
    history,
    models: MODELS,
    home: HOME_LANGUAGE,
    partners: PARTNER_LANGUAGES,
    partner: () => partnerByCode(settings.get().partnerLanguage),
    gemini() {
      requireKey();
      return gemini;
    },
    createEngine(kind: EngineKind) {
      requireKey();
      return createDemoEngine(kind, { rowIntervalMs: options.rowIntervalMs ?? 2000 });
    },
    demo: true,
  };
}
