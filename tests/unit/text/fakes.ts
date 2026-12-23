// Test helpers for Text mode: a scriptable fake GeminiService (every call returns a promise the
// test settles by hand), in-memory stores and a fake AppServices. No DOM needed; see render.tsx.
import { vi, type Mock } from 'vitest';
import type {
  AppServices,
  GeminiService,
  HistorySession,
  HistoryStore,
  KeyStore,
  ModelConfig,
  ReadResult,
  Settings,
  SettingsStore,
} from '../../../src/contracts';
import { GeminiError } from '../../../src/contracts';
import { DEFAULT_SETTINGS } from '../../../src/config/defaults';
import { HOME_LANGUAGE, PARTNER_LANGUAGES, partnerByCode } from '../../../src/config/languages';

export interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
  settled: boolean;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  const d: Deferred<T> = {
    promise,
    settled: false,
    resolve(value) {
      d.settled = true;
      resolve(value);
    },
    reject(error) {
      d.settled = true;
      reject(error);
    },
  };
  return d;
}

type Method = Exclude<keyof GeminiService, 'translateUtterance'>;
type Result<M extends Method> = Awaited<ReturnType<GeminiService[M]>>;

/**
 * A GeminiService whose calls wait until the test settles them.
 * - `auto[method]` answers that method at once (for calls a test does not care about).
 * - By default an aborted signal rejects the call with GeminiError('aborted'), like the real service.
 *   `ignoreAbort = true` makes the fake ignore aborts, to simulate a response that arrives late.
 */
export function createFakeGemini() {
  const pending: { [M in Method]?: Deferred<Result<M>>[] } = {};
  const auto: { [M in Method]?: (...args: Parameters<GeminiService[M]>) => Result<M> } = {};
  const control = { ignoreAbort: false };

  function call<M extends Method>(method: M, args: Parameters<GeminiService[M]>, signal?: AbortSignal) {
    const handler = auto[method];
    if (handler) return Promise.resolve().then(() => handler(...args));
    const d = deferred<Result<M>>();
    const list = (pending[method] ??= []) as Deferred<Result<M>>[];
    list.push(d);
    if (signal && !control.ignoreAbort) {
      const onAbort = () => {
        if (!d.settled) d.reject(new GeminiError('aborted', 'aborted'));
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    }
    return d.promise;
  }

  const service = {
    testKey: vi.fn((signal?: AbortSignal) => call('testKey', [signal], signal)),
    readText: vi.fn((...args: Parameters<GeminiService['readText']>) => call('readText', args, args[1].signal)),
    readScreenshots: vi.fn((...args: Parameters<GeminiService['readScreenshots']>) =>
      call('readScreenshots', args, args[1].signal),
    ),
    writeReply: vi.fn((...args: Parameters<GeminiService['writeReply']>) => call('writeReply', args, args[1].signal)),
    replyAlternatives: vi.fn((...args: Parameters<GeminiService['replyAlternatives']>) =>
      call('replyAlternatives', args, args[2].signal),
    ),
    backTranslate: vi.fn((...args: Parameters<GeminiService['backTranslate']>) =>
      call('backTranslate', args, args[1].signal),
    ),
    reading: vi.fn((...args: Parameters<GeminiService['reading']>) => call('reading', args, args[1].signal)),
    explain: vi.fn((...args: Parameters<GeminiService['explain']>) => call('explain', args, args[1].signal)),
    translateUtterance: vi.fn(() => Promise.reject(new Error('not used by Text mode'))),
  } satisfies GeminiService;

  function take<M extends Method>(method: M, index: number): Deferred<Result<M>> {
    const list = (pending[method] ?? []) as Deferred<Result<M>>[];
    const d = list[index];
    if (!d) throw new Error(`No call #${index} to ${method} (have ${list.length})`);
    return d;
  }

  return {
    service,
    auto,
    control,
    /** Calls made to `method` so far that have not been answered by `auto`. */
    count(method: Method): number {
      return pending[method]?.length ?? 0;
    },
    /** Resolve call #index (default: the oldest still open). */
    resolve<M extends Method>(method: M, value: Result<M>, index?: number): void {
      take(method, index ?? firstOpen(method)).resolve(value);
    },
    reject(method: Method, error: unknown, index?: number): void {
      take(method, index ?? firstOpen(method)).reject(error);
    },
  };

  function firstOpen(method: Method): number {
    const list = pending[method] ?? [];
    const index = list.findIndex((d) => !d.settled);
    if (index < 0) throw new Error(`No open call to ${method}`);
    return index;
  }
}

export type FakeGemini = ReturnType<typeof createFakeGemini>;

export function createMemorySettings(initial: Partial<Settings> = {}): SettingsStore {
  let state: Settings = { ...DEFAULT_SETTINGS, ...initial };
  const listeners = new Set<(s: Settings) => void>();
  return {
    get: () => state,
    set(patch) {
      state = { ...state, ...patch };
      for (const l of listeners) l(state);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export function createMemoryKeyStore(initial: string | null): KeyStore {
  let key = initial;
  const listeners = new Set<(k: string | null) => void>();
  return {
    get: () => key,
    set(next) {
      key = next;
      for (const l of listeners) l(key);
    },
    clear() {
      key = null;
      for (const l of listeners) l(key);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export interface MemoryHistory extends HistoryStore {
  sessions: Map<string, HistorySession>;
  put: Mock<(session: HistorySession) => Promise<void>>;
}

export function createMemoryHistory(): MemoryHistory {
  const sessions = new Map<string, HistorySession>();
  const listeners = new Set<() => void>();
  const store: MemoryHistory = {
    sessions,
    put: vi.fn(async (session: HistorySession) => {
      sessions.set(session.id, structuredClone(session));
      for (const l of listeners) l();
    }),
    async list() {
      return [...sessions.values()]
        .sort((a, b) => b.startedAt - a.startedAt)
        .map(({ entries, ...rest }) => ({ ...rest, entryCount: entries.length }));
    },
    async get(id) {
      return sessions.get(id);
    },
    async delete(id) {
      sessions.delete(id);
    },
    async clear() {
      sessions.clear();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return store;
}

const MODELS: ModelConfig = {
  apiVersion: 'v1beta',
  liveTranslate: 'fake-live',
  text: 'fake-text',
  vision: 'fake-vision',
  audio: 'fake-audio',
  judge: 'fake-judge',
  thinking: {},
};

export interface FakeServicesOptions {
  key?: string | null;
  demo?: boolean;
  settings?: Partial<Settings>;
}

export function createFakeServices(options: FakeServicesOptions = {}) {
  const gemini = createFakeGemini();
  const settings = createMemorySettings(options.settings);
  const keyStore = createMemoryKeyStore(options.key === undefined ? 'test-key-not-real' : options.key);
  const history = createMemoryHistory();
  const demo = options.demo ?? false;
  const services: AppServices = {
    settings,
    keyStore,
    history,
    models: MODELS,
    home: HOME_LANGUAGE,
    partners: PARTNER_LANGUAGES,
    partner: () => partnerByCode(settings.get().partnerLanguage),
    gemini: () => {
      if (!keyStore.get() && !demo) throw new GeminiError('no-key', 'no key');
      return gemini.service;
    },
    createEngine: () => {
      throw new Error('not used by Text mode');
    },
    demo,
  };
  return { services, gemini, settings, keyStore, history };
}

export const JA = partnerByCode('ja');

export const SAMPLE_READ: ReadResult = {
  gist: 'A friend asks whether dinner on Friday still works and suggests a later time.',
  messages: [
    { speaker: 'them', original: '金曜日の夜ご飯、まだ大丈夫？', english: 'Is Friday dinner still okay?' },
    { speaker: 'me', original: 'うん、大丈夫だよ！', english: 'Yeah, it is fine!' },
    {
      speaker: 'unknown',
      original: 'じゃあ8時でいい？',
      english: 'Then is 8 okay?',
      note: 'Casual phrasing between friends; "いい？" is a soft check, not a demand.',
    },
  ],
};
