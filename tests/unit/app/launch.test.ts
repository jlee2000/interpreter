import { describe, expect, it } from 'vitest';
import { initialTab, readLaunchOptions, rememberedTab, rememberTab } from '../../../src/app/launch';

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => void data.delete(key),
    setItem: (key, value) => void data.set(key, value),
  };
}

describe('launch options', () => {
  it('reads demo mode and the starting tab from the query string', () => {
    expect(readLaunchOptions('?demo=1&tab=text')).toEqual({ demo: true, tab: 'text' });
    expect(readLaunchOptions('?demo=true')).toEqual({ demo: true, tab: null });
    expect(readLaunchOptions('')).toEqual({ demo: false, tab: null });
    expect(readLaunchOptions('?demo=0&tab=nowhere')).toEqual({ demo: false, tab: null });
  });

  it('prefers the URL tab, then the remembered tab, then Conversation', () => {
    const storage = memoryStorage();
    expect(initialTab({ demo: false, tab: null }, storage)).toBe('conversation');
    rememberTab(storage, 'history');
    expect(rememberedTab(storage)).toBe('history');
    expect(initialTab({ demo: false, tab: null }, storage)).toBe('history');
    expect(initialTab({ demo: false, tab: 'settings' }, storage)).toBe('settings');
  });

  it('survives storage that throws or holds junk', () => {
    const broken = memoryStorage();
    broken.getItem = () => {
      throw new Error('denied');
    };
    broken.setItem = () => {
      throw new Error('denied');
    };
    expect(() => rememberTab(broken, 'text')).not.toThrow();
    expect(rememberedTab(broken)).toBeNull();
    const junk = memoryStorage();
    junk.setItem('interpreter.tab', 'elsewhere');
    expect(initialTab({ demo: false, tab: null }, junk)).toBe('conversation');
    expect(initialTab({ demo: false, tab: null }, undefined)).toBe('conversation');
  });
});
