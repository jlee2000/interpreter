import { vi, type Mock } from 'vitest';
import type {
  AppServices,
  ConversationEngine,
  ConversationRow,
  EngineErrorKind,
  EngineEvent,
  EngineKind,
  EngineStartOptions,
  EngineStatus,
  GeminiService,
  HistorySession,
  HistoryStore,
  KeyStore,
  LanguageConfig,
  ModelConfig,
  Settings,
  SettingsStore,
} from '../../../src/contracts';
import { GeminiError } from '../../../src/contracts';
import { DEFAULT_SETTINGS } from '../../../src/config/defaults';
import { HOME_LANGUAGE, PARTNER_LANGUAGES, partnerByCode } from '../../../src/config/languages';

/**
 * Test doubles for the conversation feature: a scriptable engine that records every call and
 * emits any event on demand, and an AppServices built from in-memory stores.
 */

type Listener = (event: EngineEvent) => void;

/** Start times handed out by every fake engine, so rows from later engines begin later. */
let fakeClock = 1_700_000_000_000;

export class FakeEngine implements ConversationEngine {
  readonly kind: EngineKind;
  readonly calls: Array<{ method: string; args: unknown[] }> = [];
  startOptions: EngineStartOptions | null = null;
  /** Runs synchronously inside `start()`, before it returns. */
  onStart: ((engine: FakeEngine, options: EngineStartOptions) => void) | null = null;
  /** What `start()` returns. Replace with a pending promise to hold the engine in `starting`. */
  startResult: Promise<void> = Promise.resolve();
  private readonly listeners = new Set<Listener>();
  /** Every listener ever registered, including unsubscribed ones. */
  private readonly everyListener: Listener[] = [];
  private rowCounter = 0;
  private readonly startTimes = new Map<string, number>();

  constructor(kind: EngineKind) {
    this.kind = kind;
  }

  start(options: EngineStartOptions): Promise<void> {
    this.calls.push({ method: 'start', args: [options] });
    this.startOptions = options;
    this.onStart?.(this, options);
    return this.startResult;
  }

  stop(): Promise<void> {
    this.calls.push({ method: 'stop', args: [] });
    return Promise.resolve();
  }

  setDirection(direction: EngineStartOptions['direction']): void {
    this.calls.push({ method: 'setDirection', args: [direction] });
  }

  setSpeechOutput(on: boolean): void {
    this.calls.push({ method: 'setSpeechOutput', args: [on] });
  }

  endTurn(): void {
    this.calls.push({ method: 'endTurn', args: [] });
  }

  onEvent(listener: Listener): () => void {
    this.listeners.add(listener);
    this.everyListener.push(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Deliver an event to the current listeners. */
  emit(event: EngineEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  /**
   * Deliver an event to every listener ever registered, ignoring unsubscription, the way a
   * badly behaved engine might. Proves the controller's identity guard on its own.
   */
  emitLate(event: EngineEvent): void {
    for (const listener of this.everyListener) listener(event);
  }

  status(status: EngineStatus): void {
    this.emit({ type: 'status', status });
  }

  /**
   * Emit a row. Defaults: home to partner, final, a fresh id. Returns the row sent.
   * Like a real engine, `at` comes from one clock shared by every engine and stays the same for
   * later updates of the same id, unless the patch sets it.
   */
  row(patch: Partial<ConversationRow> = {}): ConversationRow {
    this.rowCounter += 1;
    const id = patch.id ?? `r${this.rowCounter}`;
    let at = this.startTimes.get(id);
    if (at === undefined) {
      fakeClock += 1;
      at = fakeClock;
    }
    const row: ConversationRow = {
      id,
      at,
      sourceLanguage: 'en',
      targetLanguage: 'ja',
      original: `hello ${this.rowCounter}`,
      translation: `こんにちは ${this.rowCounter}`,
      final: true,
      ...patch,
    };
    this.startTimes.set(id, row.at);
    this.emit({ type: 'row', row });
    return row;
  }

  fail(kind: EngineErrorKind, message = `${kind} failure`, extra: Record<string, unknown> = {}): void {
    this.emit({ type: 'error', error: { kind, message, ...extra } });
  }

  count(method: string): number {
    return this.calls.filter((call) => call.method === method).length;
  }

  argsOf(method: string): unknown[][] {
    return this.calls.filter((call) => call.method === method).map((call) => call.args);
  }
}

export function createMemorySettings(initial: Settings): SettingsStore {
  let value = initial;
  const listeners = new Set<(settings: Settings) => void>();
  return {
    get: () => value,
    set(patch) {
      value = { ...value, ...patch };
      for (const listener of [...listeners]) listener(value);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function createMemoryKeyStore(initial: string | null): KeyStore {
  let value = initial;
  const listeners = new Set<(key: string | null) => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener(value);
  };
  return {
    get: () => value,
    set(key) {
      value = key;
      notify();
    },
    clear() {
      value = null;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface MemoryHistory extends HistoryStore {
  list: Mock<HistoryStore['list']>;
  get: Mock<HistoryStore['get']>;
  put: Mock<HistoryStore['put']>;
  delete: Mock<HistoryStore['delete']>;
  clear: Mock<HistoryStore['clear']>;
  /** A deep copy of every session passed to `put`, in order. */
  puts: HistorySession[];
  /** Make the next and later `put` calls reject. */
  failPuts: boolean;
}

export function createMemoryHistory(): MemoryHistory {
  const sessions = new Map<string, HistorySession>();
  const store: MemoryHistory = {
    puts: [],
    failPuts: false,
    list: vi.fn<HistoryStore['list']>(async () =>
      [...sessions.values()].map(({ entries, ...rest }) => ({ ...rest, entryCount: entries.length })),
    ),
    get: vi.fn<HistoryStore['get']>(async (id: string) => structuredClone(sessions.get(id))),
    put: vi.fn<HistoryStore['put']>(async (session: HistorySession) => {
      if (store.failPuts) throw new Error('disk full');
      store.puts.push(structuredClone(session));
      sessions.set(session.id, structuredClone(session));
    }),
    delete: vi.fn<HistoryStore['delete']>(async (id: string) => {
      sessions.delete(id);
    }),
    clear: vi.fn<HistoryStore['clear']>(async () => {
      sessions.clear();
    }),
    subscribe: () => () => undefined,
  };
  return store;
}

function notUsed(name: string): never {
  throw new Error(`${name} is not used by the conversation feature`);
}

export function createFakeGemini(): GeminiService & { reading: Mock<GeminiService['reading']> } {
  return {
    testKey: async () => undefined,
    readText: async () => notUsed('readText'),
    readScreenshots: async () => notUsed('readScreenshots'),
    writeReply: async () => notUsed('writeReply'),
    replyAlternatives: async () => notUsed('replyAlternatives'),
    backTranslate: async () => notUsed('backTranslate'),
    reading: vi.fn<GeminiService['reading']>(async (text: string) => `romaji(${text})`),
    explain: async () => notUsed('explain'),
    translateUtterance: async () => notUsed('translateUtterance'),
  };
}

export const FAKE_MODELS: ModelConfig = {
  apiVersion: 'v1beta',
  liveTranslate: 'fake-live-model',
  text: 'fake-text-model',
  vision: 'fake-vision-model',
  audio: 'fake-audio-model',
  judge: 'fake-judge-model',
  thinking: {},
};

export interface FakeServicesOptions {
  /** The stored key. Default: a placeholder. `null` means no key. */
  key?: string | null;
  settings?: Partial<Settings>;
  demo?: boolean;
  /** Replace the partner language returned by `services.partner()`. */
  partner?: LanguageConfig;
}

export function createFakeServices(options: FakeServicesOptions = {}) {
  const settings = createMemorySettings({ ...DEFAULT_SETTINGS, ...options.settings });
  const keyStore = createMemoryKeyStore(options.key === undefined ? 'placeholder-key' : options.key);
  const history = createMemoryHistory();
  const gemini = createFakeGemini();
  const engines: FakeEngine[] = [];
  /** Per-kind setup, applied to each engine as it is created. */
  const setup: Partial<Record<EngineKind, (engine: FakeEngine) => void>> = {};

  const createEngine = vi.fn((kind: EngineKind): ConversationEngine => {
    if (!keyStore.get()) throw new GeminiError('no-key', 'No key is stored.');
    const engine = new FakeEngine(kind);
    setup[kind]?.(engine);
    engines.push(engine);
    return engine;
  });

  const services: AppServices = {
    settings,
    keyStore,
    history,
    models: FAKE_MODELS,
    home: HOME_LANGUAGE,
    partners: PARTNER_LANGUAGES,
    partner: () => options.partner ?? partnerByCode(settings.get().partnerLanguage),
    gemini: () => {
      if (!keyStore.get()) throw new GeminiError('no-key', 'No key is stored.');
      return gemini;
    },
    createEngine,
    demo: options.demo ?? false,
  };

  return {
    services,
    settings,
    keyStore,
    history,
    gemini,
    engines,
    setup,
    createEngine,
    engine(index: number): FakeEngine {
      const engine = engines[index];
      if (!engine) throw new Error(`No engine at index ${index}; ${engines.length} created`);
      return engine;
    },
    last(): FakeEngine {
      const engine = engines.at(-1);
      if (!engine) throw new Error('No engine created yet');
      return engine;
    },
  };
}

export type FakeServices = ReturnType<typeof createFakeServices>;

/** Let pending promise callbacks run. */
export async function settle(rounds = 10): Promise<void> {
  for (let index = 0; index < rounds; index += 1) await Promise.resolve();
}
