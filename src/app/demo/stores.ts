import type {
  HistorySession,
  HistoryStore,
  HistorySummary,
  KeyStore,
  Settings,
  SettingsStore,
  Unsubscribe,
} from '../../contracts';
import { DEFAULT_SETTINGS } from '../../config/defaults';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../config/languages';
import { demoContent, type DemoLine } from './content';

/** In-memory stores for demo mode: nothing touches localStorage or IndexedDB. */

function listenerSet<T extends unknown[]>() {
  const listeners = new Set<(...args: T) => void>();
  return {
    add(listener: (...args: T) => void): Unsubscribe {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify(...args: T) {
      for (const listener of [...listeners]) listener(...args);
    },
  };
}

export function createMemorySettingsStore(initial: Settings = DEFAULT_SETTINGS): SettingsStore {
  // `get` returns the same object until something changes, as useSyncExternalStore requires.
  let current: Settings = { ...initial };
  const listeners = listenerSet<[Settings]>();
  return {
    get: () => current,
    set(patch) {
      current = { ...current, ...patch };
      listeners.notify(current);
    },
    subscribe: (listener) => listeners.add(listener),
  };
}

export function createMemoryKeyStore(initial: string | null): KeyStore {
  let current = initial;
  const listeners = listenerSet<[string | null]>();
  return {
    get: () => current,
    set(key) {
      current = key;
      listeners.notify(current);
    },
    clear() {
      current = null;
      listeners.notify(current);
    },
    subscribe: (listener) => listeners.add(listener),
  };
}

function summarize(session: HistorySession): HistorySummary {
  const { entries, ...rest } = session;
  return { ...rest, entryCount: entries.length };
}

export function createMemoryHistoryStore(seed: HistorySession[] = []): HistoryStore {
  const sessions = new Map<string, HistorySession>(seed.map((session) => [session.id, structuredClone(session)]));
  const listeners = listenerSet<[]>();
  const changed = () => {
    listeners.notify();
    return Promise.resolve();
  };
  return {
    list: () =>
      Promise.resolve(
        [...sessions.values()].map(summarize).sort((a, b) => b.startedAt - a.startedAt || b.updatedAt - a.updatedAt),
      ),
    get: (id) => Promise.resolve(sessions.has(id) ? structuredClone(sessions.get(id)) : undefined),
    put(session) {
      sessions.set(session.id, structuredClone(session));
      return changed();
    },
    delete(id) {
      sessions.delete(id);
      return changed();
    },
    clear() {
      sessions.clear();
      return changed();
    },
    subscribe: (listener) => listeners.add(listener),
  };
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function titleOf(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > 48 ? `${trimmed.slice(0, 47)}…` : trimmed;
}

/**
 * Three invented sessions: a six-row conversation, a Read with a reply, and a short Listen session.
 * Times are whole minutes before `now` (rounded down to the minute), so the list always reads the
 * same for the same clock: today 2 hours ago, yesterday, and three days ago.
 */
export function demoHistory(clock: number = Date.now()): HistorySession[] {
  const now = Math.floor(clock / MINUTE) * MINUTE;
  const partner = PARTNER_LANGUAGES[0] ?? HOME_LANGUAGE;
  const content = demoContent(partner.code);

  const rowsFrom = (lines: DemoLine[], startedAt: number, listen: boolean) =>
    lines.map((line, index) => {
      const fromPartner = listen || line.speaker === 'partner';
      return {
        type: 'row' as const,
        row: {
          id: `seed-${startedAt}-${index}`,
          at: startedAt + index * 9_000,
          sourceLanguage: fromPartner ? partner.code : HOME_LANGUAGE.code,
          targetLanguage: fromPartner ? HOME_LANGUAGE.code : partner.code,
          original: fromPartner ? line.partner : line.home,
          translation: fromPartner ? line.home : line.partner,
          reading: content.readings[line.partner],
          final: true,
        },
      };
    });

  const talkStart = now - 2 * HOUR;
  const talkRows = rowsFrom(content.dialogue.slice(0, 6), talkStart, false);

  const textStart = now - DAY - 3 * HOUR;
  const reply = content.reply.byRegister.polite;

  const listenStart = now - 3 * DAY - 5 * HOUR;
  const listenRows = rowsFrom(content.announcements.slice(0, 2), listenStart, true);

  return [
    {
      id: 'demo-session-conversation',
      kind: 'conversation',
      startedAt: talkStart,
      updatedAt: talkStart + 6 * 9_000,
      partnerLanguage: partner.code,
      title: titleOf(talkRows[0]?.row.original ?? 'Conversation'),
      mode: 'two-way',
      engine: 'live',
      entries: talkRows,
    },
    {
      id: 'demo-session-text',
      kind: 'text',
      startedAt: textStart,
      updatedAt: textStart + 4 * MINUTE,
      partnerLanguage: partner.code,
      title: titleOf(content.read.messages[0]?.original ?? 'Read'),
      entries: [
        { type: 'read', input: 'text', result: structuredClone(content.read) },
        {
          type: 'reply',
          english: content.reply.english,
          reply,
          register: 'polite',
          backTranslation: content.reply.backTranslation,
          reading: content.readings[reply],
        },
      ],
    },
    {
      id: 'demo-session-listen',
      kind: 'conversation',
      startedAt: listenStart,
      updatedAt: listenStart + 2 * 9_000,
      partnerLanguage: partner.code,
      title: titleOf(listenRows[0]?.row.original ?? 'Listen'),
      mode: 'listen',
      engine: 'standard',
      entries: listenRows,
    },
  ];
}
