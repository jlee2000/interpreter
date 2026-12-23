// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../../../src/config/defaults';
import {
  API_KEY_STORAGE_KEY,
  SETTINGS_STORAGE_KEY,
  createKeyStore,
  createSettingsStore,
  maskKey,
  sanitizeSettings,
} from '../../../src/features/settings/stores';

const FAKE_KEY = 'AIzaTESTONLY0000000000000000000000wXyZ';

/** A Storage whose every method throws, like Safari with storage blocked. */
function throwingStorage(): Storage {
  const fail = () => {
    throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  };
  return {
    get length() {
      return 0;
    },
    clear: fail,
    getItem: fail,
    key: fail,
    removeItem: fail,
    setItem: fail,
  };
}

/** What another tab writing to localStorage looks like to this one. */
function otherTabWrites(key: string, value: string | null) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
}

beforeEach(() => {
  localStorage.clear();
});

describe('settings store', () => {
  it('starts from the defaults when nothing is stored', () => {
    expect(createSettingsStore().get()).toEqual(DEFAULT_SETTINGS);
  });

  it('merges stored values over the defaults', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ register: 'formal', showReadings: true }));
    expect(createSettingsStore().get()).toEqual({ ...DEFAULT_SETTINGS, register: 'formal', showReadings: true });
  });

  it('validates field by field: an unknown partner, register or engine falls back to the default', () => {
    localStorage.setItem(
      SETTINGS_STORAGE_KEY,
      JSON.stringify({
        partnerLanguage: 'xx',
        register: 'royal',
        engine: 'turbo',
        speechOutput: 'yes',
        showReadings: true,
      }),
    );
    expect(createSettingsStore().get()).toEqual({ ...DEFAULT_SETTINGS, showReadings: true });
  });

  it('accepts every configured partner language', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ partnerLanguage: 'ko' }));
    expect(createSettingsStore().get().partnerLanguage).toBe('ko');
  });

  it('survives corrupt JSON and non-object values', () => {
    localStorage.setItem(SETTINGS_STORAGE_KEY, '{not json');
    expect(createSettingsStore().get()).toEqual(DEFAULT_SETTINGS);
    localStorage.setItem(SETTINGS_STORAGE_KEY, '42');
    expect(createSettingsStore().get()).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it('persists a change as JSON and notifies subscribers', () => {
    const store = createSettingsStore();
    const listener = vi.fn();
    store.subscribe(listener);
    // A value that differs from the default, so the change is real.
    store.set({ engine: 'live' });
    expect(store.get().engine).toBe('live');
    expect(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) ?? '{}')).toEqual({
      ...DEFAULT_SETTINGS,
      engine: 'live',
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(store.get());
    expect(createSettingsStore().get().engine).toBe('live');
  });

  it('keeps the current value when a patch holds an invalid value', () => {
    const store = createSettingsStore();
    store.set({ register: 'casual' });
    store.set({ register: 'royal' as never, engine: 'live' });
    expect(store.get()).toMatchObject({ register: 'casual', engine: 'live' });
  });

  it('returns the same object until something changes', () => {
    const store = createSettingsStore();
    const first = store.get();
    expect(store.get()).toBe(first);
    const listener = vi.fn();
    store.subscribe(listener);
    store.set({ register: first.register });
    expect(store.get()).toBe(first);
    expect(listener).not.toHaveBeenCalled();
    store.set({ speechOutput: !first.speechOutput });
    const second = store.get();
    expect(second).not.toBe(first);
    expect(store.get()).toBe(second);
  });

  it('stops notifying after unsubscribe', () => {
    const store = createSettingsStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    store.set({ showReadings: true });
    expect(listener).not.toHaveBeenCalled();
  });

  it('follows changes made in another tab', () => {
    const store = createSettingsStore();
    const listener = vi.fn();
    store.subscribe(listener);
    otherTabWrites(SETTINGS_STORAGE_KEY, JSON.stringify({ ...DEFAULT_SETTINGS, partnerLanguage: 'ko' }));
    expect(store.get().partnerLanguage).toBe('ko');
    expect(listener).toHaveBeenCalledTimes(1);

    const snapshot = store.get();
    window.dispatchEvent(new StorageEvent('storage', { key: 'some.other.key', newValue: 'x' }));
    otherTabWrites(SETTINGS_STORAGE_KEY, JSON.stringify(snapshot));
    expect(store.get()).toBe(snapshot);
    expect(listener).toHaveBeenCalledTimes(1);

    otherTabWrites(SETTINGS_STORAGE_KEY, null);
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps working in memory when localStorage throws', () => {
    const store = createSettingsStore({ storage: throwingStorage() });
    expect(store.get()).toEqual(DEFAULT_SETTINGS);
    const listener = vi.fn();
    store.subscribe(listener);
    expect(() => store.set({ register: 'formal' })).not.toThrow();
    expect(store.get().register).toBe('formal');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('writes nothing when given no storage (demo mode)', () => {
    const store = createSettingsStore({ storage: null });
    store.set({ register: 'formal', showReadings: true });
    expect(store.get()).toMatchObject({ register: 'formal', showReadings: true });
    expect(localStorage.length).toBe(0);
  });
});

describe('key store', () => {
  it('is null when nothing or only whitespace is stored', () => {
    expect(createKeyStore().get()).toBeNull();
    localStorage.setItem(API_KEY_STORAGE_KEY, '   ');
    expect(createKeyStore().get()).toBeNull();
  });

  it('trims whitespace before storing', () => {
    const store = createKeyStore();
    store.set(`  ${FAKE_KEY}\n`);
    expect(store.get()).toBe(FAKE_KEY);
    expect(localStorage.getItem(API_KEY_STORAGE_KEY)).toBe(FAKE_KEY);
    expect(createKeyStore().get()).toBe(FAKE_KEY);
  });

  it('treats setting an empty key as clearing it', () => {
    const store = createKeyStore();
    store.set(FAKE_KEY);
    store.set('   ');
    expect(store.get()).toBeNull();
    expect(localStorage.getItem(API_KEY_STORAGE_KEY)).toBeNull();
  });

  it('clears the key and notifies', () => {
    const store = createKeyStore();
    store.set(FAKE_KEY);
    const listener = vi.fn();
    store.subscribe(listener);
    store.clear();
    expect(store.get()).toBeNull();
    expect(localStorage.getItem(API_KEY_STORAGE_KEY)).toBeNull();
    expect(listener).toHaveBeenCalledWith(null);
  });

  it('notifies only when the key actually changes', () => {
    const store = createKeyStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.set(FAKE_KEY);
    store.set(` ${FAKE_KEY} `);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('follows another tab adding and removing the key', () => {
    const store = createKeyStore();
    const listener = vi.fn();
    store.subscribe(listener);
    otherTabWrites(API_KEY_STORAGE_KEY, FAKE_KEY);
    expect(store.get()).toBe(FAKE_KEY);
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(store.get()).toBe(FAKE_KEY);
    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(store.get()).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('keeps working in memory when localStorage throws', () => {
    const store = createKeyStore({ storage: throwingStorage() });
    expect(store.get()).toBeNull();
    store.set(FAKE_KEY);
    expect(store.get()).toBe(FAKE_KEY);
    store.clear();
    expect(store.get()).toBeNull();
  });

  it('masks the key as the first four and last four characters', () => {
    expect(maskKey(FAKE_KEY)).toBe('AIza…wXyZ');
    expect(maskKey(`  ${FAKE_KEY}  `)).toBe('AIza…wXyZ');
    expect(maskKey('short')).toBe('••••');
    expect(maskKey('12345678')).toBe('••••');
    expect(maskKey(FAKE_KEY)).not.toContain(FAKE_KEY.slice(4, -4));
  });
});
