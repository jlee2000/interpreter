import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { HistoryEntry, HistorySession, HistoryStore, HistorySummary, Unsubscribe } from '../../contracts';
import {
  directionLabel,
  engineLabel,
  formatClock,
  formatDateTime,
  kindLabel,
  languageLabel,
  modeLabel,
  registerLabel,
  speakerLabel,
} from './format';

/**
 * Sessions saved on this device in IndexedDB (database `interpreter`, object store `sessions`).
 * When IndexedDB is missing, fails to open, or hangs, the store falls back to memory so the app
 * keeps working, sets `persistent` to false and notifies subscribers so the screen can say so.
 */

export const HISTORY_DB_NAME = 'interpreter';
export const HISTORY_DB_VERSION = 1;
const STORE = 'sessions';
const BY_UPDATED = 'updatedAt';

interface HistoryDB extends DBSchema {
  sessions: {
    key: string;
    value: HistorySession;
    indexes: { updatedAt: number };
  };
}

/** The contract plus whether anything survives a reload. */
export interface DeviceHistoryStore extends HistoryStore {
  /** False when history lives in memory only and is lost when the app closes. */
  readonly persistent: boolean;
}

export interface HistoryStoreOptions {
  /** Database name. Tests use their own. */
  dbName?: string;
  /** Never touch IndexedDB: demo mode and tests. */
  memoryOnly?: boolean;
  /** Give up on an open that has not finished after this long. iOS Safari has hung here before. */
  openTimeoutMs?: number;
}

/** True unless the store says it keeps nothing. Stores without the flag count as persistent. */
export function isPersistentHistory(store: HistoryStore): boolean {
  return (store as Partial<DeviceHistoryStore>).persistent !== false;
}

export function summarize(session: HistorySession): HistorySummary {
  const { entries, ...rest } = session;
  return { ...rest, entryCount: entries.length };
}

function byNewest(a: { updatedAt: number }, b: { updatedAt: number }): number {
  return b.updatedAt - a.updatedAt;
}

interface Backend {
  list(): Promise<HistorySummary[]>;
  get(id: string): Promise<HistorySession | undefined>;
  put(session: HistorySession): Promise<void>;
  delete(id: string): Promise<void>;
  clear(): Promise<void>;
}

function memoryBackend(): Backend {
  const sessions = new Map<string, HistorySession>();
  return {
    list: async () => [...sessions.values()].map(summarize).sort(byNewest),
    get: async (id) => {
      const found = sessions.get(id);
      return found ? structuredClone(found) : undefined;
    },
    put: async (session) => {
      // Copy, as IndexedDB would, so later changes by the caller do not leak in.
      sessions.set(session.id, structuredClone(session));
    },
    delete: async (id) => {
      sessions.delete(id);
    },
    clear: async () => {
      sessions.clear();
    },
  };
}

function idbBackend(db: IDBPDatabase<HistoryDB>): Backend {
  return {
    async list() {
      const summaries: HistorySummary[] = [];
      const tx = db.transaction(STORE, 'readonly');
      let cursor = await tx.store.index(BY_UPDATED).openCursor(null, 'prev');
      while (cursor) {
        summaries.push(summarize(cursor.value));
        cursor = await cursor.continue();
      }
      await tx.done;
      return summaries;
    },
    get: (id) => db.get(STORE, id),
    put: async (session) => {
      await db.put(STORE, session);
    },
    delete: (id) => db.delete(STORE, id),
    clear: () => db.clear(STORE),
  };
}

function hasIndexedDB(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

/** Sessions in IndexedDB. */
export function createHistoryStore(options: HistoryStoreOptions = {}): DeviceHistoryStore {
  const dbName = options.dbName ?? HISTORY_DB_NAME;
  const timeoutMs = options.openTimeoutMs ?? 5000;
  const listeners = new Set<() => void>();
  let persistent = !options.memoryOnly && hasIndexedDB();
  let memory: Backend | null = null;
  let reopen = false;

  const notify = (): void => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  };

  const fallBackToMemory = (reason: unknown): Backend => {
    if (persistent) {
      persistent = false;
      console.warn('History will not be saved on this device: IndexedDB is unavailable.', reason);
      queueMicrotask(notify);
    }
    memory ??= memoryBackend();
    return memory;
  };

  const open = (): Promise<Backend> => {
    if (!persistent) return Promise.resolve(fallBackToMemory('memory only'));
    let opening: Promise<IDBPDatabase<HistoryDB>>;
    try {
      // `indexedDB.open` itself can throw (SecurityError when storage is blocked).
      opening = openDB<HistoryDB>(dbName, HISTORY_DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains(STORE)) {
            const store = db.createObjectStore(STORE, { keyPath: 'id' });
            store.createIndex(BY_UPDATED, 'updatedAt');
          }
        },
        blocking() {
          // A newer version wants to open in another tab: step aside and reopen on next use.
          void opening.then((db) => db.close());
          reopen = true;
        },
        terminated() {
          reopen = true;
        },
      });
    } catch (error) {
      return Promise.resolve(fallBackToMemory(error));
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`IndexedDB open took longer than ${timeoutMs} ms`)), timeoutMs);
    });
    return Promise.race([opening, timeout])
      .then((db) => idbBackend(db))
      .catch((error: unknown) => {
        // If the open finishes after we gave up, close it so it does not block anything.
        opening.then((db) => db.close()).catch(() => undefined);
        return fallBackToMemory(error);
      })
      .finally(() => clearTimeout(timer));
  };

  let current: Promise<Backend> = open();

  const backend = (): Promise<Backend> => {
    if (reopen && persistent) {
      reopen = false;
      current = open();
    }
    return current;
  };

  const write = async (action: (store: Backend) => Promise<void>): Promise<void> => {
    await action(await backend());
    notify();
  };

  return {
    get persistent() {
      return persistent;
    },
    list: async () => (await backend()).list(),
    get: async (id) => (await backend()).get(id),
    put: (session) => write((store) => store.put(session)),
    delete: (id) => write((store) => store.delete(id)),
    clear: () => write((store) => store.clear()),
    subscribe(listener: () => void): Unsubscribe {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Markdown export
// ---------------------------------------------------------------------------

/** Keep the text's own line breaks when the Markdown is rendered (two trailing spaces = hard break). */
function keepBreaks(text: string): string {
  return text.trim().replace(/\r\n?/g, '\n').split('\n').join('  \n');
}

/** Lines of one block, each a hard break, skipping empty fields. */
function block(lines: Array<string | null | undefined | false>): string {
  return lines.filter((line): line is string => typeof line === 'string' && line.trim() !== '').join('  \n');
}

function field(label: string, value: string | undefined): string | null {
  if (value === undefined || value.trim() === '') return null;
  return `${label}: ${keepBreaks(value)}`;
}

function entryToMarkdown(entry: HistoryEntry): string {
  switch (entry.type) {
    case 'row': {
      const { row } = entry;
      return block([
        `**${directionLabel(row.sourceLanguage, row.targetLanguage)}** · ${formatClock(row.at)}`,
        field('Original', row.original),
        field('Translation', row.translation),
        field('Reading', row.reading),
      ]);
    }
    case 'read': {
      const source = entry.input === 'screenshots' ? 'screenshots' : 'pasted text';
      const parts = [`### Read (${source})`, field('Gist', entry.result.gist) ?? 'Gist: (none)'];
      for (const message of entry.result.messages) {
        parts.push(
          block([
            `**${speakerLabel(message.speaker)}:** ${keepBreaks(message.original)}`,
            field('English', message.english),
            field('Note', message.note),
          ]),
        );
      }
      return parts.join('\n\n');
    }
    case 'reply':
      return [
        `### Reply (${registerLabel(entry.register)})`,
        block([
          field('English', entry.english),
          field('Reply', entry.reply),
          field('Reading', entry.reading),
          field('Back-translation', entry.backTranslation),
        ]),
      ].join('\n\n');
  }
}

/** One session as Markdown, for export. */
export function sessionToMarkdown(session: HistorySession): string {
  const meta = [
    `Partner language: ${languageLabel(session.partnerLanguage)}`,
    session.mode ? `Mode: ${modeLabel(session.mode)}` : null,
    session.engine ? `Engine: ${engineLabel(session.engine)}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');

  const body = session.entries.length
    ? session.entries.map(entryToMarkdown).join('\n\n')
    : '_No entries._';

  return `# ${kindLabel(session.kind)}, ${formatDateTime(session.startedAt)}\n\n${meta}\n\n---\n\n${body}\n`;
}
