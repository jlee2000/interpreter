import type { HistoryEntry, HistorySession, HistoryStore, LanguageCode, ReadResult, Register } from '../../contracts';
import { newId } from './ids';

/**
 * How Text mode writes history:
 * - one `kind: 'text'` session per Read result, titled from the gist;
 * - a reply made with that thread as context is appended to the same session;
 * - replies made without a thread share a "batch" session, and a new batch starts when the
 *   previous entry in it is more than 30 minutes old (or the partner language changed);
 * - a reply entry is updated in place when its back-translation and reading arrive.
 * Saving never blocks the screen: writes are queued, and failures are reported with console.warn.
 */

export const BATCH_GAP_MS = 30 * 60 * 1000;
export const TITLE_MAX = 60;

export interface ReplyRecord {
  english: string;
  reply: string;
  register: Register;
  backTranslation?: string;
  reading?: string;
}

/** Where a reply entry lives, so it can be updated later. */
export interface ReplyRef {
  sessionId: string;
  index: number;
}

export interface TextHistory {
  /** Start a session for a Read result. Returns the session id. */
  recordRead(input: 'text' | 'screenshots', result: ReadResult, partner: LanguageCode): string;
  /** Append a reply: to the thread's session when `threadSessionId` is known, else to the current batch. */
  recordReply(record: ReplyRecord, threadSessionId: string | null, partner: LanguageCode): ReplyRef;
  /** Replace a reply entry (its back-translation or reading arrived, or an alternative was chosen). */
  updateReply(ref: ReplyRef, record: ReplyRecord): void;
  /** Resolves when every queued write has finished. For tests. */
  flush(): Promise<void>;
}

export interface TextHistoryDeps {
  store: Pick<HistoryStore, 'put'>;
  now?: () => number;
  newId?: () => string;
  warn?: (message: string, detail: string) => void;
}

/** First words of `text`, cut at a word boundary, for the history list. */
export function makeTitle(text: string, max: number = TITLE_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  const base = space >= max / 2 ? cut.slice(0, space) : cut;
  return `${base.replace(/[\s,.;:!?、。]+$/u, '')}…`;
}

export type ReplyHistoryEntry = Extract<HistoryEntry, { type: 'reply' }>;

export function replyEntry(record: ReplyRecord): ReplyHistoryEntry {
  const entry: ReplyHistoryEntry = {
    type: 'reply',
    english: record.english,
    reply: record.reply,
    register: record.register,
  };
  if (record.backTranslation !== undefined) entry.backTranslation = record.backTranslation;
  if (record.reading !== undefined && record.reading !== '') entry.reading = record.reading;
  return entry;
}

export function createTextHistory(deps: TextHistoryDeps): TextHistory {
  const now = deps.now ?? (() => Date.now());
  const makeId = deps.newId ?? newId;
  const warn =
    deps.warn ??
    ((message: string, detail: string) => {
      console.warn(message, detail);
    });

  const sessions = new Map<string, HistorySession>();
  let batch: { id: string; lastEntryAt: number } | null = null;
  let queue: Promise<void> = Promise.resolve();

  function save(session: HistorySession): void {
    sessions.set(session.id, session);
    queue = queue
      .then(() => deps.store.put(session))
      .catch((error: unknown) => {
        warn('Text history could not be saved:', error instanceof Error ? error.message : String(error));
      });
  }

  function append(session: HistorySession, entry: HistoryEntry, at: number): ReplyRef {
    const next: HistorySession = { ...session, updatedAt: at, entries: [...session.entries, entry] };
    save(next);
    return { sessionId: next.id, index: next.entries.length - 1 };
  }

  return {
    recordRead(input, result, partner) {
      const at = now();
      const firstMessage = result.messages[0]?.english ?? '';
      const session: HistorySession = {
        id: makeId(),
        kind: 'text',
        startedAt: at,
        updatedAt: at,
        partnerLanguage: partner,
        title: makeTitle(result.gist || firstMessage) || 'Read',
        entries: [{ type: 'read', input, result }],
      };
      save(session);
      return session.id;
    },

    recordReply(record, threadSessionId, partner) {
      const at = now();
      const entry = replyEntry(record);
      const thread = threadSessionId ? sessions.get(threadSessionId) : undefined;
      if (thread) return append(thread, entry, at);

      const current = batch ? sessions.get(batch.id) : undefined;
      if (current && batch && at - batch.lastEntryAt <= BATCH_GAP_MS && current.partnerLanguage === partner) {
        batch = { id: current.id, lastEntryAt: at };
        return append(current, entry, at);
      }
      const session: HistorySession = {
        id: makeId(),
        kind: 'text',
        startedAt: at,
        updatedAt: at,
        partnerLanguage: partner,
        title: makeTitle(record.english) || 'Reply',
        entries: [entry],
      };
      batch = { id: session.id, lastEntryAt: at };
      save(session);
      return { sessionId: session.id, index: 0 };
    },

    updateReply(ref, record) {
      const session = sessions.get(ref.sessionId);
      if (!session || session.entries[ref.index]?.type !== 'reply') return;
      const entries = [...session.entries];
      entries[ref.index] = replyEntry(record);
      save({ ...session, entries });
    },

    flush() {
      return queue;
    },
  };
}
