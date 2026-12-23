import type { Tab } from '../core/navigation';

/** Every tab, in tab-bar order. */
export const TABS: readonly Tab[] = ['conversation', 'text', 'history', 'settings'];

const TAB_STORAGE_KEY = 'interpreter.tab';

export interface LaunchOptions {
  /** `?demo=1`: canned data, no network, no microphone, no real storage. */
  demo: boolean;
  /** `?tab=text` and so on: the tab to open first, overriding the remembered one. */
  tab: Tab | null;
}

export function isTab(value: unknown): value is Tab {
  return typeof value === 'string' && (TABS as readonly string[]).includes(value);
}

/** Reads the launch options from a query string such as `?demo=1&tab=text`. */
export function readLaunchOptions(search: string): LaunchOptions {
  const params = new URLSearchParams(search);
  const demo = params.get('demo');
  const tab = params.get('tab');
  return {
    demo: demo === '1' || demo === 'true',
    tab: isTab(tab) ? tab : null,
  };
}

/** The tab remembered for this browser tab, or null. Storage can throw in some private modes. */
export function rememberedTab(storage: Storage | undefined): Tab | null {
  try {
    const value = storage?.getItem(TAB_STORAGE_KEY);
    return isTab(value) ? value : null;
  } catch {
    return null;
  }
}

export function rememberTab(storage: Storage | undefined, tab: Tab): void {
  try {
    storage?.setItem(TAB_STORAGE_KEY, tab);
  } catch {
    // Not remembering the tab is harmless.
  }
}

/** URL first, then the remembered tab, then Conversation. */
export function initialTab(options: LaunchOptions, storage: Storage | undefined): Tab {
  return options.tab ?? rememberedTab(storage) ?? 'conversation';
}

export function sessionStore(): Storage | undefined {
  try {
    return typeof window === 'undefined' ? undefined : window.sessionStorage;
  } catch {
    return undefined;
  }
}
