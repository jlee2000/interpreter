import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { vi } from 'vitest';
import type { AppServices, GeminiService, HistoryStore, LanguageConfig, ModelConfig } from '../../../src/contracts';
import { GeminiError } from '../../../src/contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../../src/config/languages';
import { ServicesProvider } from '../../../src/core/services';
import { createHistoryStore } from '../../../src/features/history/store';
import { createKeyStore, createSettingsStore } from '../../../src/features/settings/stores';

/**
 * A fake AppServices for screen tests: real in-memory stores, a scripted `testKey`,
 * and every other Gemini call failing loudly so a test notices if a screen calls it.
 */

const TEST_MODELS: ModelConfig = {
  apiVersion: 'test',
  liveTranslate: 'test-live',
  text: 'test-text',
  vision: 'test-vision',
  audio: 'test-audio',
  judge: 'test-judge',
  thinking: {},
};

export interface FakeServicesOptions {
  /** What `gemini().testKey()` does. Defaults to resolving. */
  testKey?: (signal?: AbortSignal) => Promise<void>;
  /** A key already stored. */
  key?: string;
  demo?: boolean;
  history?: HistoryStore;
  partners?: LanguageConfig[];
  /** Where the settings and key stores persist. Defaults to memory only. */
  storage?: Storage | null;
}

export function createFakeServices(options: FakeServicesOptions = {}) {
  const storage = options.storage ?? null;
  const settings = createSettingsStore({ storage });
  const keyStore = createKeyStore({ storage });
  if (options.key) keyStore.set(options.key);
  const partners = options.partners ?? PARTNER_LANGUAGES;
  const testKey = vi.fn(options.testKey ?? (async () => undefined));

  const unused = (name: string) => () => {
    throw new Error(`${name} is not used in this test`);
  };
  const service: GeminiService = {
    testKey,
    readText: unused('readText'),
    readScreenshots: unused('readScreenshots'),
    writeReply: unused('writeReply'),
    replyAlternatives: unused('replyAlternatives'),
    backTranslate: unused('backTranslate'),
    reading: unused('reading'),
    explain: unused('explain'),
    translateUtterance: unused('translateUtterance'),
  };

  const services: AppServices = {
    settings,
    keyStore,
    history: options.history ?? createHistoryStore({ memoryOnly: true }),
    models: TEST_MODELS,
    home: HOME_LANGUAGE,
    partners,
    partner: () => {
      const code = settings.get().partnerLanguage;
      const found = partners.find((language) => language.code === code) ?? partners[0];
      if (!found) throw new Error('no partners');
      return found;
    },
    gemini: () => {
      if (!keyStore.get()) throw new GeminiError('no-key', 'no key');
      return service;
    },
    createEngine: unused('createEngine'),
    demo: options.demo ?? false,
  };

  return { services, testKey };
}

export function renderWithServices(ui: ReactElement, services: AppServices) {
  return render(<ServicesProvider services={services}>{ui}</ServicesProvider>);
}

/** A promise with its resolve and reject exposed, for holding a call open mid-test. */
export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
