import type { AppServices, EngineDeps, EngineKind, GeminiService } from '../contracts';
import { GeminiError } from '../contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES, partnerByCode } from '../config/languages';
import { MODELS, createGeminiService, createSdkTransport } from '../gemini';
import {
  createHalfDuplexGate,
  createMicSource,
  createPcmPlayer,
  createSpeechOutput,
  createWakeLock,
} from '../audio';
import { createStandardEngine } from '../engines/standard';
import { createLiveEngine } from '../live';
import { createKeyStore, createSettingsStore } from '../features/settings/stores';
import { createHistoryStore } from '../features/history/store';

/**
 * The real service container: the one place where modules are wired together.
 * The key is read from the key store at call time, so a key change takes effect at once.
 */
export function createAppServices(): AppServices {
  const settings = createSettingsStore();
  const keyStore = createKeyStore();
  const history = createHistoryStore();

  const requireKey = (): string => {
    const key = keyStore.get();
    if (!key) throw new GeminiError('no-key', 'Add your Gemini API key in Settings first.');
    return key;
  };

  let bound: { key: string; service: GeminiService } | null = null;
  const gemini = (): GeminiService => {
    const key = requireKey();
    if (!bound || bound.key !== key) {
      bound = { key, service: createGeminiService(createSdkTransport(key, MODELS), MODELS) };
    }
    return bound.service;
  };

  return {
    settings,
    keyStore,
    history,
    models: MODELS,
    home: HOME_LANGUAGE,
    partners: PARTNER_LANGUAGES,
    partner: () => partnerByCode(settings.get().partnerLanguage),
    gemini,
    createEngine(kind: EngineKind) {
      const apiKey = requireKey();
      // Fresh audio parts for every conversation: nothing is shared between runs.
      const deps: EngineDeps = {
        mic: createMicSource(),
        player: createPcmPlayer(),
        speech: createSpeechOutput(),
        gate: createHalfDuplexGate(),
        wakeLock: createWakeLock(),
        gemini: gemini(),
        apiKey,
        models: MODELS,
      };
      return kind === 'live' ? createLiveEngine(deps) : createStandardEngine(deps);
    },
    demo: false,
  };
}
