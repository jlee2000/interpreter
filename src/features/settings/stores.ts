import type { EngineChoice, KeyStore, Register, Settings, SettingsStore, Unsubscribe } from '../../contracts';
import { DEFAULT_SETTINGS } from '../../config/defaults';
import { PARTNER_LANGUAGES } from '../../config/languages';

/**
 * Settings and the API key, both in this browser's localStorage.
 *
 * Both stores:
 * - return the same snapshot from `get()` until something changes, because `get()` feeds
 *   `useSyncExternalStore` and a new object on every call would loop forever;
 * - follow the `storage` event, so two tabs stay in step;
 * - keep working in memory when localStorage is missing or throws (private mode, quota, blocked).
 */

export const SETTINGS_STORAGE_KEY = 'interpreter.settings.v1';
export const API_KEY_STORAGE_KEY = 'interpreter.apiKey';

export interface LocalStoreOptions {
  /**
   * Where to persist. Defaults to `window.localStorage`.
   * `null` keeps everything in memory and writes nothing: demo mode and tests.
   */
  storage?: Storage | null;
}

const REGISTERS: readonly Register[] = ['casual', 'polite', 'formal'];
const ENGINES: readonly EngineChoice[] = ['auto', 'live', 'standard'];

function defaultStorage(): Storage | null {
  try {
    if (typeof window === 'undefined') return null;
    return window.localStorage ?? null;
  } catch {
    // Accessing localStorage itself throws when storage is blocked.
    return null;
  }
}

function resolveStorage(options: LocalStoreOptions | undefined): Storage | null {
  if (options && 'storage' in options) return options.storage ?? null;
  return defaultStorage();
}

function readItem(storage: Storage | null, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

/** True when the value reached storage. False means it lives in memory only. */
function writeItem(storage: Storage | null, key: string, value: string | null): boolean {
  if (!storage) return false;
  try {
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

/** Calls `onChange` when another tab changes `key` (or clears all storage). */
function watchOtherTabs(storage: Storage | null, key: string, onChange: () => void): void {
  if (!storage || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  window.addEventListener('storage', (event: StorageEvent) => {
    if (event.key !== null && event.key !== key) return;
    if (event.storageArea && event.storageArea !== storage) return;
    onChange();
  });
}

/** One failing listener must not stop the others. Its error is rethrown later, never logged here. */
function notifyAll<T>(listeners: Set<(value: T) => void>, value: T): void {
  for (const listener of [...listeners]) {
    try {
      listener(value);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

function isPartnerCode(value: unknown): value is string {
  return typeof value === 'string' && PARTNER_LANGUAGES.some((language) => language.code === value);
}

function isRegister(value: unknown): value is Register {
  return typeof value === 'string' && (REGISTERS as readonly string[]).includes(value);
}

function isEngine(value: unknown): value is EngineChoice {
  return typeof value === 'string' && (ENGINES as readonly string[]).includes(value);
}

/** Field by field: a valid value in `raw` wins, anything else falls back to `base`. */
export function sanitizeSettings(raw: unknown, base: Settings = DEFAULT_SETTINGS): Settings {
  const source = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    partnerLanguage: isPartnerCode(source.partnerLanguage) ? source.partnerLanguage : base.partnerLanguage,
    register: isRegister(source.register) ? source.register : base.register,
    engine: isEngine(source.engine) ? source.engine : base.engine,
    speechOutput: typeof source.speechOutput === 'boolean' ? source.speechOutput : base.speechOutput,
    showReadings: typeof source.showReadings === 'boolean' ? source.showReadings : base.showReadings,
  };
}

function sameSettings(a: Settings, b: Settings): boolean {
  return (
    a.partnerLanguage === b.partnerLanguage &&
    a.register === b.register &&
    a.engine === b.engine &&
    a.speechOutput === b.speechOutput &&
    a.showReadings === b.showReadings
  );
}

function parseSettings(text: string | null): Settings {
  if (text === null) return DEFAULT_SETTINGS;
  try {
    return sanitizeSettings(JSON.parse(text), DEFAULT_SETTINGS);
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/** Settings in localStorage, merged over DEFAULT_SETTINGS. */
export function createSettingsStore(options?: LocalStoreOptions): SettingsStore {
  const storage = resolveStorage(options);
  const listeners = new Set<(settings: Settings) => void>();
  let current: Settings = parseSettings(readItem(storage, SETTINGS_STORAGE_KEY));

  const replace = (next: Settings): void => {
    if (sameSettings(next, current)) return;
    current = next;
    notifyAll(listeners, current);
  };

  watchOtherTabs(storage, SETTINGS_STORAGE_KEY, () => {
    replace(parseSettings(readItem(storage, SETTINGS_STORAGE_KEY)));
  });

  return {
    get: () => current,
    set(patch: Partial<Settings>) {
      const next = sanitizeSettings({ ...current, ...patch }, current);
      if (sameSettings(next, current)) return;
      writeItem(storage, SETTINGS_STORAGE_KEY, JSON.stringify(next));
      replace(next);
    },
    subscribe(listener: (settings: Settings) => void): Unsubscribe {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

// ---------------------------------------------------------------------------
// API key
// ---------------------------------------------------------------------------

function normaliseKey(value: string | null): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/**
 * The API key in localStorage. The value is never logged: listeners get it, nothing else does.
 */
export function createKeyStore(options?: LocalStoreOptions): KeyStore {
  const storage = resolveStorage(options);
  const listeners = new Set<(key: string | null) => void>();
  let current: string | null = normaliseKey(readItem(storage, API_KEY_STORAGE_KEY));

  const replace = (next: string | null): void => {
    if (next === current) return;
    current = next;
    notifyAll(listeners, current);
  };

  watchOtherTabs(storage, API_KEY_STORAGE_KEY, () => {
    replace(normaliseKey(readItem(storage, API_KEY_STORAGE_KEY)));
  });

  return {
    get: () => current,
    set(key: string) {
      const next = normaliseKey(key);
      writeItem(storage, API_KEY_STORAGE_KEY, next);
      replace(next);
    },
    clear() {
      writeItem(storage, API_KEY_STORAGE_KEY, null);
      replace(null);
    },
    subscribe(listener: (key: string | null) => void): Unsubscribe {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The key as shown on screen: first 4 and last 4 characters around an ellipsis.
 * A key too short to hide anything that way is shown as dots only.
 */
export function maskKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length <= 8) return '••••';
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}
