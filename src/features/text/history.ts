import type { HistoryEntry, HistorySession, HistoryStore, LanguageCode, ReadResult, Register } from '../../contracts';
import { newId } from './ids';

/**
 * How Text mode writes history:
 * - one `kind: 'text'` session per Read result, titled from the gist;
 * - a reply made with that thread as context is appended to the same session;
 * - replies made without a thread share a "batch" session, and a new batch starts when the
 *   previous entry in it is more than 30 minutes old (or the partner language changed);
 * - a reply entry is updated in place when its back-translation and reading arrive.
 *
 * Deletion sticks. The user can delete a session (or all of them) in History at any time, and
 * this module only learns of it from the store. So before re-saving a session that has been saved
 * before, it checks the session is still there. When it is gone, that session and every entry
 * already in it are forgotten: a late back-translation or reading for one of them saves nothing,
 * and anything new (another reply in the thread or batch) starts a fresh session with a new id.
 *
 * Saving never blocks the screen: every change runs in one ordered queue, and failures are
 * reported with console.warn and skipped.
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

/** A handle on one reply entry, so it can be updated later. Opaque: the entry may move or be deleted. */
export interface ReplyRef {
  readonly key: string;
}

export interface TextHistory {
  /**
   * Start a session for a Read result. Returns the thread id: pass it to `recordReply` for replies
   * in that thread. It is the session's id, and stays valid if the user deletes the session.
   */
  recordRead(input: 'text' | 'screenshots', result: ReadResult, partner: LanguageCode): string;
  /** Append a reply: to the thread's session when `threadId` is known, else to the current batch. */
  recordReply(record: ReplyRecord, threadId: string | null, partner: LanguageCode): ReplyRef;
  /** Replace a reply entry (its back-translation or reading arrived, or an alternative was chosen). */
  updateReply(ref: ReplyRef, record: ReplyRecord): void;
  /** Resolves when every queued write has finished. For tests. */
  flush(): Promise<void>;
}

export interface TextHistoryDeps {
  store: Pick<HistoryStore, 'put' | 'get'>;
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

/** A session as this module knows it. */
interface LiveSession {
  id: string;
  startedAt: number;
  updatedAt: number;
  partnerLanguage: LanguageCode;
  title: string;
  entries: HistoryEntry[];
  /** At least one put succeeded, so the user may have deleted it since. */
  saved: boolean;
  /** The user deleted it: never write it again. */
  gone: boolean;
}

function toSession(live: LiveSession): HistorySession {
  return {
    id: live.id,
    kind: 'text',
    startedAt: live.startedAt,
    updatedAt: live.updatedAt,
    partnerLanguage: live.partnerLanguage,
    title: live.title,
    entries: [...live.entries],
  };
}

export function createTextHistory(deps: TextHistoryDeps): TextHistory {
  const now = deps.now ?? (() => Date.now());
  const makeId = deps.newId ?? newId;
  const warn =
    deps.warn ??
    ((message: string, detail: string) => {
      console.warn(message, detail);
    });

  /** Thread id (from recordRead) to the session that holds that thread now. */
  const threads = new Map<string, LiveSession>();
  /** ReplyRef key to where that entry lives. */
  const slots = new Map<string, { session: LiveSession; index: number }>();
  let batch: { session: LiveSession; lastEntryAt: number } | null = null;
  let refs = 0;
  let queue: Promise<void> = Promise.resolve();

  function enqueue(job: () => Promise<void>): void {
    queue = queue.then(job).catch((error: unknown) => {
      warn('Text history could not be saved:', error instanceof Error ? error.message : String(error));
    });
  }

  function fresh(at: number, partner: LanguageCode, title: string): LiveSession {
    return {
      id: makeId(),
      startedAt: at,
      updatedAt: at,
      partnerLanguage: partner,
      title,
      entries: [],
      saved: false,
      gone: false,
    };
  }

  /** Forget a session the user deleted, and every entry in it. */
  function forget(session: LiveSession): void {
    session.gone = true;
    if (batch?.session === session) batch = null;
    for (const [key, slot] of slots) if (slot.session === session) slots.delete(key);
  }

  /**
   * True when the session may be written: it was never saved, or it is still in the store.
   * A store read that fails rejects, so the job is skipped rather than risk bringing back a deletion.
   */
  async function writable(session: LiveSession): Promise<boolean> {
    if (session.gone) return false;
    if (!session.saved) return true;
    if (await deps.store.get(session.id)) return true;
    forget(session);
    return false;
  }

  async function save(session: LiveSession): Promise<void> {
    await deps.store.put(toSession(session));
    session.saved = true;
  }

  /** The session a new reply goes into, starting a fresh one where the old one was deleted. */
  async function replyTarget(threadId: string | null, at: number, partner: LanguageCode, english: string) {
    const title = makeTitle(english) || 'Reply';
    const thread = threadId !== null ? threads.get(threadId) : undefined;
    if (threadId !== null && thread) {
      if (await writable(thread)) return thread;
      const replacement = fresh(at, partner, title);
      threads.set(threadId, replacement);
      return replacement;
    }
    const current = batch;
    if (
      current &&
      at - current.lastEntryAt <= BATCH_GAP_MS &&
      current.session.partnerLanguage === partner &&
      (await writable(current.session))
    ) {
      current.lastEntryAt = at;
      return current.session;
    }
    const session = fresh(at, partner, title);
    batch = { session, lastEntryAt: at };
    return session;
  }

  return {
    recordRead(input, result, partner) {
      const at = now();
      const firstMessage = result.messages[0]?.english ?? '';
      const session = fresh(at, partner, makeTitle(result.gist || firstMessage) || 'Read');
      session.entries.push({ type: 'read', input, result });
      threads.set(session.id, session);
      enqueue(() => save(session));
      return session.id;
    },

    recordReply(record, threadId, partner) {
      const at = now();
      refs += 1;
      const ref: ReplyRef = { key: `reply-${refs}` };
      const entry = replyEntry(record);
      enqueue(async () => {
        const session = await replyTarget(threadId, at, partner, record.english);
        session.entries.push(entry);
        session.updatedAt = at;
        slots.set(ref.key, { session, index: session.entries.length - 1 });
        await save(session);
      });
      return ref;
    },

    updateReply(ref, record) {
      enqueue(async () => {
        const slot = slots.get(ref.key);
        if (!slot || !(await writable(slot.session))) return;
        slot.session.entries[slot.index] = replyEntry(record);
        await save(slot.session);
      });
    },

    flush() {
      return queue;
    },
  };
}
