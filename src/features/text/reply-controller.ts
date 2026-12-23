import type { GeminiService, LanguageConfig, Register, ReplyOptions, ThreadMessage } from '../../contracts';
import { GeminiError } from '../../contracts';
import { describeError } from '../../core/messages';
import { copyText } from './clipboard';
import type { ReplyRecord, ReplyRef, TextHistory } from './history';
import { newId } from './ids';
import { createLatestOnly } from './latest';
import type { ShownError } from './read-controller';
import { createStore, type Store } from './store';

export const COPIED_MS = 2000;

/** One background value: a back-translation or a reading. `token` ties a response to its request. */
export type Async<T> =
  | { status: 'idle' }
  | { status: 'loading'; token: number }
  | { status: 'done'; value: T }
  | { status: 'error'; error: ShownError };

/** A reply text with its own independent back-translation and reading. */
export interface ReplyVariant {
  key: string;
  text: string;
  back: Async<string>;
  reading: Async<string>;
}

export interface ReplyContext {
  messages: ThreadMessage[];
  /** Thread id from `TextHistory.recordRead`, so replies land in the Read result's session. */
  sessionId: string | null;
}

export interface ReplyResultView {
  id: string;
  /** What produced this result: the English, register, partner and thread at the time. */
  english: string;
  register: Register;
  partner: LanguageConfig;
  thread: ThreadMessage[] | undefined;
  main: ReplyVariant;
  alternatives: ReplyVariant[];
  alternativesBusy: boolean;
  /** True once an alternatives request has answered for this result. */
  alternativesLoaded: boolean;
  historyRef: ReplyRef;
}

export interface ReplyState {
  english: string;
  register: Register;
  /** Set when the register was chosen here, so a settings change no longer overrides it. */
  registerTouched: boolean;
  showReading: boolean;
  readingTouched: boolean;
  context: ReplyContext | null;
  busy: boolean;
  error: ShownError | null;
  result: ReplyResultView | null;
  copied: boolean;
  copyFailed: boolean;
}

export interface ReplyDeps {
  gemini(): GeminiService;
  partner(): LanguageConfig;
  online(): boolean;
  history: TextHistory;
  initialRegister: Register;
  initialShowReading: boolean;
  copy?: (text: string) => Promise<boolean>;
}

export interface ReplyController {
  readonly store: Store<ReplyState>;
  setEnglish(english: string): void;
  setRegister(register: Register): void;
  /** Follow the settings defaults until the user picks something here. */
  syncDefaults(register: Register, showReading: boolean): void;
  setContext(context: ReplyContext | null): void;
  setShowReading(on: boolean): void;
  submit(): Promise<void>;
  cancel(): void;
  requestAlternatives(): Promise<void>;
  /** Make an alternative the main reply. The previous main reply takes its place in the list. */
  promote(key: string): void;
  retryBack(key: string): void;
  retryReading(): void;
  /** Call straight from the tap handler: the clipboard write starts before any await. */
  copy(): Promise<void>;
  dispose(): void;
}

const offlineError = () => describeError(new GeminiError('offline', 'The device is offline'));

function variant(text: string): ReplyVariant {
  return { key: newId(), text, back: { status: 'idle' }, reading: { status: 'idle' } };
}

function settled<T>(value: Async<T>): T | undefined {
  return value.status === 'done' ? value.value : undefined;
}

function needsFetch<T>(value: Async<T>): boolean {
  return value.status === 'idle' || value.status === 'error';
}

function withField(v: ReplyVariant, field: 'back' | 'reading', value: Async<string>): ReplyVariant {
  return field === 'back' ? { ...v, back: value } : { ...v, reading: value };
}

export function createReplyController(deps: ReplyDeps): ReplyController {
  const store = createStore<ReplyState>({
    english: '',
    register: deps.initialRegister,
    registerTouched: false,
    showReading: deps.initialShowReading,
    readingTouched: false,
    context: null,
    busy: false,
    error: null,
    result: null,
    copied: false,
    copyFailed: false,
  });
  const writing = createLatestOnly();
  const alternativesRequest = createLatestOnly();
  const copy = deps.copy ?? copyText;
  let tokens = 0;
  let copyTimer: ReturnType<typeof setTimeout> | null = null;

  function clearCopyTimer(): void {
    if (copyTimer !== null) clearTimeout(copyTimer);
    copyTimer = null;
  }

  /** Apply `fn` to the variant with this key in the current result. False when it is gone (stale). */
  function updateVariant(key: string, fn: (v: ReplyVariant) => ReplyVariant | null): boolean {
    let changed = false;
    store.update((s) => {
      const r = s.result;
      if (!r) return s;
      if (r.main.key === key) {
        const next = fn(r.main);
        if (!next) return s;
        changed = true;
        return { ...s, result: { ...r, main: next } };
      }
      const index = r.alternatives.findIndex((alt) => alt.key === key);
      const current = r.alternatives[index];
      if (!current) return s;
      const next = fn(current);
      if (!next) return s;
      const alternatives = [...r.alternatives];
      alternatives[index] = next;
      changed = true;
      return { ...s, result: { ...r, alternatives } };
    });
    return changed;
  }

  function findVariant(key: string): { result: ReplyResultView; variant: ReplyVariant } | null {
    const r = store.get().result;
    if (!r) return null;
    const found = r.main.key === key ? r.main : r.alternatives.find((alt) => alt.key === key);
    return found ? { result: r, variant: found } : null;
  }

  function recordOf(r: ReplyResultView): ReplyRecord {
    const record: ReplyRecord = { english: r.english, reply: r.main.text, register: r.register };
    const back = settled(r.main.back);
    const reading = settled(r.main.reading);
    if (back !== undefined) record.backTranslation = back;
    if (reading !== undefined) record.reading = reading;
    return record;
  }

  /** Keep the history entry in step with the main reply. */
  function syncHistory(key: string): void {
    const r = store.get().result;
    if (r && r.main.key === key) deps.history.updateReply(r.historyRef, recordOf(r));
  }

  /**
   * Fetch a back-translation or reading for one variant. The back-translation request gets the
   * partner-language text and the partner config only: never the English input.
   */
  function fetchFor(key: string, field: 'back' | 'reading'): void {
    const found = findVariant(key);
    if (!found) return;
    const { result, variant: target } = found;
    if (field === 'reading' && !result.partner.reading) return;
    tokens += 1;
    const token = tokens;
    updateVariant(key, (v) => withField(v, field, { status: 'loading', token }));
    let call: Promise<string>;
    try {
      const gemini = deps.gemini();
      call =
        field === 'back'
          ? gemini.backTranslate(target.text, { partner: result.partner })
          : gemini.reading(target.text, { partner: result.partner });
    } catch (error) {
      call = Promise.reject(error);
    }
    const isMine = (v: ReplyVariant) => {
      const state = v[field];
      return state.status === 'loading' && state.token === token;
    };
    call.then(
      (value) => {
        const applied = updateVariant(key, (v) =>
          isMine(v) ? withField(v, field, { status: 'done', value: value.trim() }) : null,
        );
        if (applied) syncHistory(key);
      },
      (error: unknown) => {
        updateVariant(key, (v) =>
          isMine(v) ? withField(v, field, { status: 'error', error: describeError(error) }) : null,
        );
      },
    );
  }

  function wantsReading(r: ReplyResultView): boolean {
    return store.get().showReading && r.partner.reading !== null;
  }

  async function submit(): Promise<void> {
    const s = store.get();
    const english = s.english.trim();
    if (!english || s.busy) return;
    if (!deps.online()) {
      store.set({ error: offlineError() });
      return;
    }
    let gemini: GeminiService;
    try {
      gemini = deps.gemini();
    } catch (error) {
      store.set({ error: describeError(error) });
      return;
    }
    const partner = deps.partner();
    const register = s.register;
    const context = s.context;
    const thread = context?.messages;
    const ticket = writing.start();
    alternativesRequest.cancel();
    store.set({ busy: true, error: null });
    try {
      const options: ReplyOptions = { partner, register, signal: ticket.signal };
      if (thread) options.thread = thread;
      const reply = (await gemini.writeReply(english, options)).trim();
      if (!ticket.isCurrent()) return;
      if (!reply) throw new GeminiError('bad-response', 'The reply was empty');
      const main = variant(reply);
      const historyRef = deps.history.recordReply({ english, reply, register }, context?.sessionId ?? null, partner.code);
      const result: ReplyResultView = {
        id: newId(),
        english,
        register,
        partner,
        thread,
        main,
        alternatives: [],
        alternativesBusy: false,
        alternativesLoaded: false,
        historyRef,
      };
      clearCopyTimer();
      store.set({ busy: false, result, copied: false, copyFailed: false });
      // Both start after the reply is on screen and never hold it up.
      fetchFor(main.key, 'back');
      if (wantsReading(result)) fetchFor(main.key, 'reading');
    } catch (error) {
      if (!ticket.isCurrent()) return;
      const shown = describeError(error);
      store.set({ busy: false, error: shown.kind === 'aborted' ? null : shown });
    }
  }

  async function requestAlternatives(): Promise<void> {
    const r = store.get().result;
    if (!r || r.alternativesBusy) return;
    if (!deps.online()) {
      store.set({ error: offlineError() });
      return;
    }
    let gemini: GeminiService;
    try {
      gemini = deps.gemini();
    } catch (error) {
      store.set({ error: describeError(error) });
      return;
    }
    const resultId = r.id;
    const patch = (fields: Partial<ReplyResultView>) =>
      store.update((s) => (s.result?.id === resultId ? { ...s, result: { ...s.result, ...fields } } : s));
    const ticket = alternativesRequest.start();
    store.set({ error: null });
    patch({ alternativesBusy: true });
    try {
      const options: ReplyOptions = { partner: r.partner, register: r.register, signal: ticket.signal };
      if (r.thread) options.thread = r.thread;
      const list = await gemini.replyAlternatives(r.english, r.main.text, options);
      const current = store.get().result;
      if (!ticket.isCurrent() || current?.id !== resultId) return;
      const seen = new Set([current.main.text]);
      const fresh: ReplyVariant[] = [];
      for (const raw of list) {
        const text = raw.trim();
        if (!text || seen.has(text)) continue;
        seen.add(text);
        fresh.push(variant(text));
      }
      patch({ alternatives: fresh, alternativesBusy: false, alternativesLoaded: true });
      for (const alt of fresh) fetchFor(alt.key, 'back');
    } catch (error) {
      if (!ticket.isCurrent()) return;
      patch({ alternativesBusy: false });
      const shown = describeError(error);
      if (shown.kind !== 'aborted') store.set({ error: shown });
    }
  }

  return {
    store,
    setEnglish(english) {
      store.set({ english });
    },
    setRegister(register) {
      store.set({ register, registerTouched: true });
    },
    syncDefaults(register, showReading) {
      const s = store.get();
      const patch: Partial<ReplyState> = {};
      if (!s.registerTouched && s.register !== register) patch.register = register;
      if (!s.readingTouched && s.showReading !== showReading) patch.showReading = showReading;
      if (Object.keys(patch).length > 0) store.set(patch);
      if (patch.showReading) {
        const r = store.get().result;
        if (r && needsFetch(r.main.reading)) fetchFor(r.main.key, 'reading');
      }
    },
    setContext(context) {
      store.set({ context });
    },
    setShowReading(on) {
      store.set({ showReading: on, readingTouched: true });
      const r = store.get().result;
      if (on && r && needsFetch(r.main.reading)) fetchFor(r.main.key, 'reading');
    },
    submit,
    cancel() {
      writing.cancel();
      store.set({ busy: false });
    },
    requestAlternatives,
    promote(key) {
      const r = store.get().result;
      if (!r) return;
      const index = r.alternatives.findIndex((alt) => alt.key === key);
      const chosen = r.alternatives[index];
      if (!chosen) return;
      const alternatives = [...r.alternatives];
      alternatives[index] = r.main;
      const next: ReplyResultView = { ...r, main: chosen, alternatives };
      clearCopyTimer();
      store.set({ result: next, copied: false, copyFailed: false });
      deps.history.updateReply(next.historyRef, recordOf(next));
      if (needsFetch(chosen.back)) fetchFor(chosen.key, 'back');
      if (wantsReading(next) && needsFetch(chosen.reading)) fetchFor(chosen.key, 'reading');
    },
    retryBack(key) {
      fetchFor(key, 'back');
    },
    retryReading() {
      const r = store.get().result;
      if (r) fetchFor(r.main.key, 'reading');
    },
    copy() {
      const r = store.get().result;
      if (!r) return Promise.resolve();
      const key = r.main.key;
      return copy(r.main.text).then((ok) => {
        if (store.get().result?.main.key !== key) return;
        clearCopyTimer();
        if (!ok) {
          store.set({ copied: false, copyFailed: true });
          return;
        }
        store.set({ copied: true, copyFailed: false });
        copyTimer = setTimeout(() => {
          copyTimer = null;
          store.set({ copied: false });
        }, COPIED_MS);
      });
    },
    dispose() {
      writing.cancel();
      alternativesRequest.cancel();
      clearCopyTimer();
    },
  };
}
