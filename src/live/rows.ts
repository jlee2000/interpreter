/**
 * Builds conversation rows from the transcript deltas of one or two Live sessions.
 *
 * What the stream offers (docs/gemini-notes.md 1.5 and 1.8): no end-of-turn signal; input
 * deltas for all speech, tagged with their language; output deltas only for speech in another
 * language than the session's target; translation that lags the speech by one to several
 * seconds and keeps going after the other person has started talking.
 *
 * The rules:
 * - In the session targeting X, an input delta in a language other than X is source text and
 *   an output delta is translation. Input deltas in X are the other session's business; they
 *   only tell this session that someone else spoke ("own-language speech").
 * - A row opens at the first text for it and is emitted once it holds words.
 * - Source text starts a new row when the session has no open row, when own-language speech
 *   came in between, or when the open row was sealed a while ago.
 * - When the other session opens a row, this session's open row is sealed: it keeps taking
 *   the late tail of its own translation but is no longer extended by new speech, and it is
 *   finalized after the quiet period.
 * - After a quiet period with no new text, a row stops taking new speech: short when the
 *   translation has caught up with the source, longer while it looks unfinished, and held off
 *   while the speaker who was talking when it opened is still talking. Translated audio does not
 *   hold it open: it trails its text by up to several seconds (measured), and waiting for it
 *   merged the next utterance into the row.
 * - A row that no longer takes speech still takes the late tail of its translation (a lagging
 *   session delivers it seconds later); it is finalized (`final: true`) once that has been quiet
 *   for a while too: 10 s, or 20 s while its translation has not reached a sentence end (a tail
 *   was measured 15.5 s late). Once the session's next row has opened, later output goes to
 *   the new row: in the recordings the model more often drops a tail than delivers it after
 *   the next utterance began, and sending the next sentence to the old row stole the new
 *   row's first sentence (tried and measured: 5 segments worse, none better). An upper bound
 *   ends any row.
 * - Translated audio with no open row is the tail of the session's last row: a session's audio
 *   is one sequential stream that trails its text, measured by up to 13 s.
 */
import type { ConversationRow, LanguageCode } from '../contracts';
import { appendDelta, cleanTranscript, hasWords, primaryLanguage } from './text';

export interface RowTimings {
  /** Quiet time after which a row whose translation has caught up takes no new speech. */
  quietMs: number;
  /** The same, for a row whose translation looks unfinished (source ahead, or no sentence end yet). */
  awaitTranslationMs: number;
  /** A row that takes no new speech is finalized once its translation has been quiet this long. */
  tailMs: number;
  /** The same, while its translation has not reached a sentence end. */
  unfinishedTailMs: number;
  /** Source text this soon after a seal still belongs to the sealed row. */
  sealContinuationMs: number;
  /** No row stays open longer than this. */
  maxRowMs: number;
  /** Until a row is this old, speech heard near the phone keeps it open (the translation may stall mid-sentence). */
  softMaxRowMs: number;
  /** Translated audio this soon after a row was finalized still belongs to it. */
  lateAudioMs: number;
  /** How far back the other session's transcript of the same words is looked for, to date a row. */
  matchWindowMs: number;
  /** After source text in a language this session does not handle, its output is ignored this long. */
  rejectMs: number;
}

export const DEFAULT_ROW_TIMINGS: RowTimings = {
  quietMs: 1500,
  awaitTranslationMs: 3500,
  tailMs: 10000,
  unfinishedTailMs: 20000,
  sealContinuationMs: 4000,
  maxRowMs: 45000,
  softMaxRowMs: 20000,
  lateAudioMs: 30000,
  matchWindowMs: 90000,
  rejectMs: 3000,
};

const SENTENCE_END = /[.?!。？！…」』)"'”]$/u;

/** True while a translation has text but has not reached the end of a sentence. */
const unfinishedTranslation = (row: { rawTranslation: string }) =>
  row.rawTranslation.trim() !== '' && !SENTENCE_END.test(row.rawTranslation.trimEnd());

export interface SlotSpec {
  /** The session's target language. */
  target: LanguageCode;
  /**
   * The source language of this session's rows: the other language of the configured pair.
   * Detected language codes decide routing only; a misdetected code (or a third language)
   * never shows up as a row's language.
   */
  assumedSource: LanguageCode;
  /** Which source languages this session handles. */
  accepts: (language: string) => boolean;
}

interface RowState {
  id: string;
  slot: SlotState;
  /** When the words were first transcribed by either session: the row's place in the conversation. */
  at: number;
  /** When this session opened the row. */
  openedAt: number;
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  rawOriginal: string;
  rawTranslation: string;
  lastSourceAt: number;
  lastTranslationAt: number;
  lastTextAt: number;
  /** End of the last translated audio tagged with this row. */
  lastAudioAt: number;
  sealedAt: number | null;
  /** When the row stopped taking new speech (it still takes its translation tail). */
  speechClosedAt: number | null;
  emitted: boolean;
  closedAt: number | null;
}

interface SlotState {
  spec: SlotSpec;
  current: RowState | null;
  last: RowState | null;
  ownSinceSource: boolean;
  rejectingUntil: number;
  /** Recent input deltas in this session's own target language: the other session's source speech. */
  ownLog: Array<{ t: number; key: string; language: string }>;
  /** First source deltas of rows this session opened before the other session had transcribed them. */
  unmatchedStarts: Array<{ t: number; key: string; language: string }>;
}

/** Speech heard near the phone, from the microphone frames. */
export interface LocalSpeech {
  /** Last frame with speech. */
  lastAt: number;
  /** Start of the current burst of speech (bursts are split by pauses). */
  burstStart: number;
}

/** Comparison key for a transcript delta: both sessions transcribe the same speech identically. */
const deltaKey = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}]/gu, '');

export interface RowTrackerOptions {
  slots: SlotSpec[];
  timings?: Partial<RowTimings>;
  onRow: (row: ConversationRow) => void;
  /** Row ids are `${idPrefix}${n}`. */
  idPrefix?: string;
}

export class RowTracker {
  readonly timings: RowTimings;
  private readonly slots = new Map<string, SlotState>();
  private readonly onRow: (row: ConversationRow) => void;
  private readonly idPrefix: string;
  private counter = 0;

  constructor(options: RowTrackerOptions) {
    this.timings = { ...DEFAULT_ROW_TIMINGS, ...options.timings };
    this.onRow = options.onRow;
    this.idPrefix = options.idPrefix ?? 'live-';
    for (const spec of options.slots) {
      this.slots.set(primaryLanguage(spec.target), {
        spec,
        current: null,
        last: null,
        ownSinceSource: false,
        rejectingUntil: 0,
        ownLog: [],
        unmatchedStarts: [],
      });
    }
  }

  /** Replace what each session accepts (direction changes). */
  setAccepts(target: LanguageCode, accepts: (language: string) => boolean): void {
    const slot = this.slot(target);
    if (slot) slot.spec = { ...slot.spec, accepts };
  }

  input(target: LanguageCode, text: string, languageCode: string, now: number): void {
    const slot = this.slot(target);
    if (!slot || text === '') return;
    const language = primaryLanguage(languageCode);
    if (language === primaryLanguage(slot.spec.target)) {
      slot.ownSinceSource = true;
      this.logOwn(slot, deltaKey(text), language, now);
      return;
    }
    if (language !== '' && !slot.spec.accepts(language)) {
      slot.ownSinceSource = true;
      slot.rejectingUntil = now + this.timings.rejectMs;
      return;
    }
    slot.rejectingUntil = 0;
    let row = slot.current;
    const sealedLongAgo = row?.sealedAt != null && now - row.sealedAt > this.timings.sealContinuationMs;
    if (!row || slot.ownSinceSource || sealedLongAgo || row.speechClosedAt !== null) {
      row = this.open(slot, now);
      row.at = this.firstHeard(slot, language, text, now);
    }
    slot.ownSinceSource = false;
    row.rawOriginal = appendDelta(row.rawOriginal, text);
    row.lastSourceAt = now;
    row.lastTextAt = now;
    this.publish(row, now);
  }

  output(target: LanguageCode, text: string, now: number): void {
    const slot = this.slot(target);
    if (!slot || text === '' || now < slot.rejectingUntil) return;
    const row = slot.current ?? this.open(slot, now);
    row.rawTranslation = appendDelta(row.rawTranslation, text);
    row.lastTranslationAt = now;
    row.lastTextAt = now;
    this.publish(row, now);
  }

  /**
   * Translated audio with speech in it arrived for this session. Returns the row it belongs
   * to, or null when it should be dropped.
   */
  audio(target: LanguageCode, durationMs: number, now: number): { id: string; at: number } | null {
    const slot = this.slot(target);
    if (!slot || now < slot.rejectingUntil) return null;
    // The audio of a session is one sequential stream that trails its text: with no open row,
    // speech audio is the tail of the last one.
    let row = slot.current;
    if (!row && slot.last?.closedAt != null && now - slot.last.closedAt <= this.timings.lateAudioMs) {
      row = slot.last;
    }
    row ??= this.open(slot, now);
    row.lastAudioAt = now + durationMs;
    return { id: row.id, at: row.at };
  }

  /**
   * Finalize rows whose quiet period or upper bound has passed. Call a few times a second.
   * `local` is speech heard near the phone: while the burst of speech that was going on when
   * a young, unsealed row opened continues, the row stays open even if the translation stalls.
   */
  tick(now: number, local?: LocalSpeech): void {
    for (const slot of this.slots.values()) {
      const row = slot.current;
      if (!row) continue;
      if (now - row.openedAt >= this.timings.maxRowMs) {
        this.close(row, now);
        continue;
      }
      const tailWait = unfinishedTranslation(row) ? this.timings.unfinishedTailMs : this.timings.tailMs;
      if (row.speechClosedAt !== null) {
        if (now - row.lastTextAt >= tailWait) this.close(row, now);
        continue;
      }
      // The translation looks unfinished while the source is ahead of it or it has not reached
      // the end of a sentence: wait longer for its tail.
      const unfinished = row.lastSourceAt > row.lastTranslationAt || !SENTENCE_END.test(row.rawTranslation.trimEnd());
      const quiet = unfinished ? this.timings.awaitTranslationMs : this.timings.quietMs;
      // An audio-only row (no text yet) lives as long as its audio keeps coming.
      let lastActivity = row.emitted ? row.lastTextAt : Math.max(row.lastTextAt, row.lastAudioAt);
      if (
        local &&
        row.emitted &&
        row.sealedAt === null &&
        local.burstStart <= row.openedAt &&
        now - row.openedAt < this.timings.softMaxRowMs
      ) {
        lastActivity = Math.max(lastActivity, local.lastAt);
      }
      if (now - lastActivity < quiet) continue;
      if (!row.emitted) {
        this.close(row, now); // audio with no text: nothing to show
        continue;
      }
      row.speechClosedAt = now;
      if (now - row.lastTextAt >= tailWait) this.close(row, now);
    }
  }

  /** Finalize every open row (stop). */
  finalizeAll(now: number): void {
    for (const slot of this.slots.values()) if (slot.current) this.close(slot.current, now);
  }

  /** Open rows, for tests and diagnostics. */
  openRows(): ConversationRow[] {
    return [...this.slots.values()].flatMap((slot) => (slot.current ? [this.snapshot(slot.current)] : []));
  }

  /**
   * When these words were first transcribed: the other session sends its own-language
   * transcript of the same speech, often seconds earlier or later than this one. Both
   * sessions transcribe speech in the same order, so matching only moves forward: entries
   * older than a match are dropped, and an entry that arrives after this session already
   * opened the row is paired with it at once (`logOwn`) so it can never match a later row.
   */
  private firstHeard(slot: SlotState, language: string, text: string, now: number): number {
    const key = deltaKey(text);
    if (!key) return now;
    for (const other of this.slots.values()) {
      if (other === slot) continue;
      const index = other.ownLog.findIndex(
        (entry) => entry.key === key && entry.language === language && now - entry.t <= this.timings.matchWindowMs,
      );
      if (index >= 0) {
        const match = other.ownLog[index]!;
        other.ownLog = other.ownLog.slice(index + 1);
        return Math.min(now, match.t);
      }
    }
    slot.unmatchedStarts = [
      ...slot.unmatchedStarts.filter((entry) => now - entry.t <= this.timings.matchWindowMs),
      { t: now, key, language },
    ];
    return now;
  }

  /** Record an own-language delta, unless it is the other session's row start arriving late. */
  private logOwn(slot: SlotState, key: string, language: string, now: number): void {
    if (!key) return;
    for (const other of this.slots.values()) {
      if (other === slot) continue;
      const index = other.unmatchedStarts.findIndex(
        (entry) => entry.key === key && entry.language === language && now - entry.t <= this.timings.matchWindowMs,
      );
      if (index >= 0) {
        other.unmatchedStarts = other.unmatchedStarts.slice(index + 1);
        return;
      }
    }
    slot.ownLog = [...slot.ownLog.filter((entry) => now - entry.t <= this.timings.matchWindowMs), { t: now, key, language }];
  }

  private slot(target: LanguageCode): SlotState | undefined {
    return this.slots.get(primaryLanguage(target));
  }

  private open(slot: SlotState, now: number): RowState {
    if (slot.current) this.close(slot.current, now);
    const row: RowState = {
      id: `${this.idPrefix}${++this.counter}`,
      slot,
      at: now,
      openedAt: now,
      sourceLanguage: slot.spec.assumedSource,
      targetLanguage: slot.spec.target,
      rawOriginal: '',
      rawTranslation: '',
      lastSourceAt: 0,
      lastTranslationAt: 0,
      lastTextAt: now,
      lastAudioAt: 0,
      sealedAt: null,
      speechClosedAt: null,
      emitted: false,
      closedAt: null,
    };
    slot.current = row;
    slot.ownSinceSource = false;
    return row;
  }

  private close(row: RowState, now: number): void {
    if (row.closedAt !== null) return;
    row.closedAt = now;
    if (row.slot.current === row) row.slot.current = null;
    if (row.emitted) {
      row.slot.last = row;
      this.onRow(this.snapshot(row));
    }
  }

  private publish(row: RowState, now: number): void {
    const snapshot = this.snapshot(row);
    if (!row.emitted) {
      if (!hasWords(snapshot.original) && !hasWords(snapshot.translation)) return;
      row.emitted = true;
      // A row has opened: the other session's open row takes no new speech from now on.
      for (const other of this.slots.values()) {
        if (other !== row.slot && other.current?.emitted && other.current.sealedAt === null) {
          other.current.sealedAt = now;
        }
      }
    }
    this.onRow(snapshot);
  }

  private snapshot(row: RowState): ConversationRow {
    return {
      id: row.id,
      at: row.at,
      sourceLanguage: row.sourceLanguage,
      targetLanguage: row.targetLanguage,
      original: cleanTranscript(row.rawOriginal),
      translation: cleanTranscript(row.rawTranslation),
      final: row.closedAt !== null,
    };
  }
}
