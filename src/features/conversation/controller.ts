import type {
  AppServices,
  ConversationEngine,
  ConversationMode,
  ConversationRow,
  Direction,
  EngineChoice,
  EngineError,
  EngineEvent,
  EngineKind,
  EngineStartOptions,
  EngineStatus,
  HistorySession,
  LanguageCode,
  LanguageConfig,
  Settings,
  Unsubscribe,
} from '../../contracts';
import { GeminiError, MicError } from '../../contracts';
import { GEMINI_ERROR_TEXT, MIC_ERROR_TEXT } from '../../core/messages';
import { newId, partnerSide, sessionTitle } from './rows';

/**
 * The conversation controller drives one ConversationEngine at a time for the Conversation screen.
 * Plain TypeScript with no React, so every rule below is unit-tested with fake engines.
 *
 * - `start()` runs inside the tap handler and calls `createEngine()` and `engine.start()` before any
 *   `await`: iPhone Safari unlocks audio and the microphone only inside the tap.
 * - The engine comes from `settings.engine`. `auto` starts Live and, once per start, falls back to
 *   Standard when Live reports `live-unavailable`, keeping the rows already on screen.
 * - Every engine listener is guarded by engine identity: an engine that has been stopped or
 *   replaced can never change the screen again.
 * - Readings and history run in the background. Neither can delay a row or stop a conversation.
 */

export interface ConversationState {
  running: boolean;
  /** `idle` whenever `running` is false. */
  status: EngineStatus;
  /** The engine in use, or null when stopped. */
  engineKind: EngineKind | null;
  mode: ConversationMode;
  direction: Direction;
  speechOutput: boolean;
  /** In order of first appearance. */
  rows: ConversationRow[];
  /** True after this start fell back from Live to Standard. */
  fellBack: boolean;
  error: EngineError | null;
  notice: string | null;
  /** True after Start was refused because no key is stored. The screen shows the no-key notice. */
  needsKey: boolean;
  /** The partner language of the running conversation, or the one the next start will use. */
  partner: LanguageConfig;
}

export interface ConversationController {
  subscribe(listener: () => void): Unsubscribe;
  /** The same object until something changes, for `useSyncExternalStore`. */
  getSnapshot(): ConversationState;
  /** Call straight from the tap handler. Never rejects. */
  start(): Promise<void>;
  /** Never rejects. */
  stop(): Promise<void>;
  /** Only while stopped. */
  setMode(mode: ConversationMode): void;
  setDirection(direction: Direction): void;
  setSpeechOutput(on: boolean): void;
  endTurn(): void;
  /** Empties the rows on screen. History keeps what it saved; the next row starts a new session. */
  clear(): void;
  dismissNotice(): void;
  dismissError(): void;
  /**
   * Connects to the page (`pagehide`) and to settings. Returns the matching cleanup, which also
   * stops a running conversation. Kept apart from construction so React StrictMode can mount twice.
   */
  attach(): () => void;
}

export interface ConversationControllerOptions {
  /** Checked before starting. Default: `navigator.onLine`. */
  isOnline?: () => boolean;
  /** Changes to the history session are saved this long after the first unsaved change. */
  historyDelayMs?: number;
  /** How long a notice stays on screen. */
  noticeMs?: number;
  /** How long a fallback waits for the Live engine to stop before starting Standard. */
  fallbackStopTimeoutMs?: number;
}

export const FALLBACK_MESSAGE = 'Live translation is unavailable right now. Using the Standard engine.';

/** The engine a start will use for this setting. */
export function plannedEngine(choice: EngineChoice): EngineKind {
  return choice === 'standard' ? 'standard' : 'live';
}

/** Anything thrown at the controller, as an error the screen can show. */
export function toEngineError(error: unknown): EngineError {
  if (error instanceof GeminiError) {
    return { kind: 'gemini', geminiError: error.kind, message: GEMINI_ERROR_TEXT[error.kind], detail: error.message };
  }
  if (error instanceof MicError) {
    return { kind: 'mic', micError: error.kind, message: MIC_ERROR_TEXT[error.kind], detail: error.message };
  }
  return {
    kind: 'unknown',
    message: GEMINI_ERROR_TEXT.unknown,
    detail: error instanceof Error ? error.message : String(error),
  };
}

const OFFLINE_ERROR: EngineError = { kind: 'gemini', geminiError: 'offline', message: GEMINI_ERROR_TEXT.offline };

const READING_CACHE_LIMIT = 300;

function defaultIsOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

/** Resolves when the promise settles or after `ms`, whichever comes first. Never rejects. */
function settleWithin(promise: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    promise.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      () => {
        clearTimeout(timer);
        resolve();
      },
    );
  });
}

function stopQuietly(engine: ConversationEngine): Promise<void> {
  try {
    return Promise.resolve(engine.stop()).catch(() => undefined);
  } catch {
    return Promise.resolve();
  }
}

/** An engine the controller is listening to. Events are handled only while it is `current`. */
interface Bound {
  engine: ConversationEngine;
  token: number;
  unsubscribe: Unsubscribe;
}

/** One press of Start, including a fallback engine started for it. */
interface Run {
  options: EngineStartOptions;
  choice: EngineChoice;
  fallbackUsed: boolean;
}

interface RowRecord {
  row: ConversationRow;
  /** Arrival order: breaks ties between rows with the same `at`. */
  seq: number;
  partner: LanguageConfig;
  session: SessionRecorder;
  /** Partner-language text a reading was requested for (or supplied by the engine). */
  readingFor?: string;
}

/** A row's time for ordering. A missing or broken `at` sorts after every real one. */
function orderTime(record: RowRecord): number {
  return Number.isFinite(record.row.at) ? record.row.at : Number.MAX_SAFE_INTEGER;
}

/** Rows are ordered by when they began (`at`), then by arrival, so the order is stable. */
function compareRecords(a: RowRecord, b: RowRecord): number {
  return orderTime(a) - orderTime(b) || a.seq - b.seq;
}

/** Collects the rows of one history session and saves them. */
interface SessionRecorder {
  add(record: RowRecord, engine: EngineKind): void;
  /** A final row changed: create the session if needed and schedule a save. */
  changed(): void;
  /** Save now if a save is pending. */
  flush(): void;
}

export function createConversationController(
  services: AppServices,
  options: ConversationControllerOptions = {},
): ConversationController {
  const isOnline = options.isOnline ?? defaultIsOnline;
  const historyDelayMs = options.historyDelayMs ?? 1000;
  const noticeMs = options.noticeMs ?? 6000;
  const fallbackStopTimeoutMs = options.fallbackStopTimeoutMs ?? 1500;

  const initialSettings = services.settings.get();
  let lastSpeechSetting = initialSettings.speechOutput;

  let state: ConversationState = {
    running: false,
    status: 'idle',
    engineKind: null,
    mode: 'two-way',
    direction: 'auto',
    speechOutput: initialSettings.speechOutput,
    rows: [],
    fellBack: false,
    error: null,
    notice: null,
    needsKey: false,
    partner: services.partner(),
  };
  const listeners = new Set<() => void>();

  function setState(patch: Partial<ConversationState>): void {
    state = { ...state, ...patch };
    for (const listener of [...listeners]) listener();
  }

  let current: Bound | null = null;
  let run: Run | null = null;
  let engineCounter = 0;
  /** The direction to restore when leaving Listen mode. */
  let twoWayDirection: Direction = 'auto';
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;

  // Rows on screen, sorted with compareRecords.
  let records: RowRecord[] = [];
  let rowSeq = 0;
  const byId = new Map<string, RowRecord>();
  /** `${engine token}:${engine row id}` to the record, so ids from different engines never collide. */
  const bySource = new Map<string, RowRecord>();

  // History.
  let recorder: SessionRecorder | null = null;
  const pendingSaves = new Set<SessionRecorder>();

  // Readings, shared by rows with the same text.
  const readingRequests = new Map<string, Promise<string>>();

  // ---------------------------------------------------------------------------
  // History
  // ---------------------------------------------------------------------------

  function warnHistory(what: string, error: unknown): void {
    console.warn(`Conversation history could not be ${what}:`, error instanceof Error ? error.name : 'unknown');
  }

  /** Resolves true when the put succeeded. Never rejects, never throws. */
  function putQuietly(session: HistorySession): Promise<boolean> {
    try {
      return Promise.resolve(services.history.put(session)).then(
        () => true,
        (error: unknown) => {
          warnHistory('saved', error);
          return false;
        },
      );
    } catch (error) {
      warnHistory('saved', error);
      return Promise.resolve(false);
    }
  }

  /**
   * Resolves true when the session is still in the store. A failed check counts as gone: a
   * session the user deleted must never come back, and the worst case of a wrong "gone" is that
   * later rows go into a session of their own. Never rejects, never throws.
   */
  function existsQuietly(id: string): Promise<boolean> {
    try {
      return Promise.resolve(services.history.get(id)).then(
        (session) => session !== undefined,
        (error: unknown) => {
          warnHistory('checked', error);
          return false;
        },
      );
    } catch (error) {
      warnHistory('checked', error);
      return Promise.resolve(false);
    }
  }

  function createRecorder(mode: ConversationMode, partnerLanguage: LanguageCode): SessionRecorder {
    /** Rows that belong to the current session, saved or not yet. */
    let members: RowRecord[] = [];
    /** Members that went into a successful put under the current id. */
    const saved = new Set<RowRecord>();
    let id: string | null = null;
    /** When the session began, used only when no saved row has a usable `at`. */
    let begunAt = 0;
    let engine: EngineKind | undefined;
    let timer: ReturnType<typeof setTimeout> | null = null;
    /** A save is between its existence check and the end of its put. */
    let saving = false;
    /** Another save was asked for while one was running. */
    let again = false;

    const beginSession = (): boolean => {
      if (!members.some((member) => member.row.final)) return false;
      id = newId();
      begunAt = Date.now();
      return true;
    };

    /** One save. Before re-saving a session that was saved before, check that it still exists. */
    const saveOnce = async (): Promise<void> => {
      if (id === null) return;
      if (saved.size > 0 && !(await existsQuietly(id))) {
        // The user deleted it in History: forget the session and every row it already held,
        // including rows that have gained a reading since. Rows never saved start a new one.
        members = members.filter((member) => !saved.has(member));
        saved.clear();
        id = null;
        if (!beginSession()) return;
      }
      // Saved in the same order as on screen.
      const included = members.filter((member) => member.row.final).sort(compareRecords);
      const first = included[0];
      if (id === null || !first) return;
      const session: HistorySession = {
        id,
        kind: 'conversation',
        startedAt: Number.isFinite(first.row.at) ? first.row.at : begunAt,
        updatedAt: Date.now(),
        partnerLanguage,
        title: sessionTitle(first.row),
        mode,
        entries: included.map((member) => ({ type: 'row', row: member.row })),
      };
      if (engine) session.engine = engine;
      const savedId = id;
      // Awaited so the next save's existence check runs after this put has landed.
      if ((await putQuietly(session)) && id === savedId) {
        for (const member of included) saved.add(member);
      }
    };

    const save = () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      pendingSaves.delete(self);
      if (saving) {
        // Never two saves at once: run once more when the current one is done.
        again = true;
        return;
      }
      saving = true;
      void (async () => {
        try {
          do {
            again = false;
            await saveOnce();
          } while (again);
        } catch (error) {
          warnHistory('saved', error);
        } finally {
          saving = false;
        }
      })();
    };

    const self: SessionRecorder = {
      add(record, kind) {
        members.push(record);
        engine = kind;
      },
      changed() {
        // The session is created lazily, when its first row becomes final.
        if (id === null && !beginSession()) return;
        if (timer !== null) return;
        timer = setTimeout(save, historyDelayMs);
        pendingSaves.add(self);
      },
      flush() {
        if (timer !== null) save();
      },
    };
    return self;
  }

  function flushSaves(): void {
    for (const pending of [...pendingSaves]) pending.flush();
  }

  // ---------------------------------------------------------------------------
  // Rows and readings
  // ---------------------------------------------------------------------------

  function commitRows(): void {
    setState({ rows: records.map((record) => record.row) });
  }

  /** Insert in order. Rows nearly always arrive last, so search from the end. */
  function place(record: RowRecord): void {
    let index = records.length;
    while (index > 0 && compareRecords(records[index - 1] as RowRecord, record) > 0) index -= 1;
    records.splice(index, 0, record);
  }

  function uniqueRowId(id: string): string {
    const base = id || 'row';
    let candidate = base;
    let suffix = 2;
    while (byId.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    return candidate;
  }

  function trimmedPartnerSide(row: ConversationRow, partner: LanguageConfig): string | undefined {
    return partnerSide(row, partner.code)?.trim() || undefined;
  }

  function upsertRow(bound: Bound, incoming: ConversationRow): void {
    const sourceKey = `${bound.token}:${incoming.id}`;
    let record = bySource.get(sourceKey);
    if (!record) {
      const partner = run?.options.partner ?? state.partner;
      recorder ??= createRecorder(run?.options.mode ?? state.mode, partner.code);
      const row: ConversationRow = { ...incoming, id: uniqueRowId(incoming.id) };
      rowSeq += 1;
      record = { row, seq: rowSeq, partner, session: recorder };
      if (row.reading) record.readingFor = trimmedPartnerSide(row, partner);
      bySource.set(sourceKey, record);
      byId.set(row.id, record);
      place(record);
      recorder.add(record, bound.engine.kind);
    } else {
      const previous = record.row;
      const next: ConversationRow = { ...incoming, id: previous.id };
      const text = trimmedPartnerSide(next, record.partner);
      if (next.reading) {
        record.readingFor = text;
      } else if (previous.reading && text === trimmedPartnerSide(previous, record.partner)) {
        // Engines do not know about readings fetched here: keep it while the text is the same.
        next.reading = previous.reading;
      } else {
        delete next.reading;
      }
      record.row = next;
      if (!Object.is(next.at, previous.at)) {
        // Only a changed start time moves a row.
        records = records.filter((other) => other !== record);
        place(record);
      }
    }
    commitRows();
    if (record.row.final) {
      requestReading(record);
      record.session.changed();
    }
  }

  /** Mark every open row final: its engine is gone and will not finish it. */
  function finalizeOpenRows(): void {
    const opened = records.filter((record) => !record.row.final);
    if (opened.length === 0) return;
    for (const record of opened) record.row = { ...record.row, final: true };
    commitRows();
    for (const record of opened) {
      requestReading(record);
      record.session.changed();
    }
  }

  function requestReading(record: RowRecord): void {
    const { partner } = record;
    if (!partner.reading || !services.settings.get().showReadings) return;
    const text = trimmedPartnerSide(record.row, partner);
    if (!text || record.readingFor === text) return;
    record.readingFor = text;

    const key = `${partner.code}\u0000${text}`;
    let request = readingRequests.get(key);
    if (!request) {
      try {
        request = Promise.resolve(services.gemini().reading(text, { partner }));
      } catch {
        return; // no key, or no service: readings are optional
      }
      if (readingRequests.size >= READING_CACHE_LIMIT) {
        const oldest = readingRequests.keys().next().value;
        if (oldest !== undefined) readingRequests.delete(oldest);
      }
      readingRequests.set(key, request);
    }
    request.then(
      (reading) => applyReading(record, text, reading),
      () => {
        // Failures are ignored. Forget them so a later row with the same text may try again.
        readingRequests.delete(key);
      },
    );
  }

  function applyReading(record: RowRecord, text: string, reading: string): void {
    const clean = typeof reading === 'string' ? reading.trim() : '';
    if (!clean || record.readingFor !== text) return;
    if (trimmedPartnerSide(record.row, record.partner) !== text) return;
    record.row = { ...record.row, reading: clean };
    if (byId.get(record.row.id) === record) commitRows();
    record.session.changed();
  }

  // ---------------------------------------------------------------------------
  // Engines
  // ---------------------------------------------------------------------------

  function bind(engine: ConversationEngine): Bound {
    engineCounter += 1;
    const bound: Bound = { engine, token: engineCounter, unsubscribe: () => undefined };
    current = bound;
    bound.unsubscribe = engine.onEvent((event) => {
      if (current !== bound) return; // a dropped engine never changes the screen
      handleEvent(bound, event);
    });
    return bound;
  }

  function drop(bound: Bound): void {
    if (current === bound) current = null;
    try {
      bound.unsubscribe();
    } catch {
      // The identity guard above already ignores this engine.
    }
  }

  /** Bind the engine and call `engine.start()` synchronously. */
  function launch(engine: ConversationEngine, forRun: Run): Promise<void> {
    const bound = bind(engine);
    let started: Promise<void>;
    try {
      started = Promise.resolve(engine.start({ ...forRun.options }));
    } catch (error) {
      started = Promise.reject(error);
    }
    return started.then(
      () => {
        if (current === bound && state.running && state.status === 'starting') setState({ status: 'listening' });
      },
      (error: unknown) => {
        // The contract says start never rejects; treat it as an error event if it does.
        if (current === bound) handleError(bound, toEngineError(error));
      },
    );
  }

  function handleEvent(bound: Bound, event: EngineEvent): void {
    switch (event.type) {
      case 'status':
        if (state.running) setState({ status: event.status === 'stopped' ? 'idle' : event.status });
        break;
      case 'row':
        upsertRow(bound, event.row);
        break;
      case 'error':
        handleError(bound, event.error);
        break;
      case 'notice':
        showNotice(event.message);
        break;
    }
  }

  function handleError(bound: Bound, error: EngineError): void {
    const forRun = run;
    if (
      forRun &&
      error.kind === 'live-unavailable' &&
      bound.engine.kind === 'live' &&
      forRun.choice === 'auto' &&
      !forRun.fallbackUsed
    ) {
      forRun.fallbackUsed = true;
      void fallBack(bound, forRun, error);
      return;
    }
    if (error.detail) console.warn('Conversation engine stopped:', error.kind, error.detail);
    drop(bound);
    endRun({ error });
    void stopQuietly(bound.engine);
  }

  async function fallBack(live: Bound, forRun: Run, error: EngineError): Promise<void> {
    console.warn('Live engine unavailable, falling back to Standard:', error.detail ?? error.message);
    drop(live);
    finalizeOpenRows();
    setState({ status: 'starting' });
    // Let Live release the shared microphone before Standard asks for it. No tap is needed:
    // every engine unlocked audio and the microphone inside the original tap.
    await settleWithin(stopQuietly(live.engine), fallbackStopTimeoutMs);
    if (run !== forRun || current !== null) return; // stopped or restarted meanwhile

    let standard: ConversationEngine;
    try {
      standard = services.createEngine('standard');
    } catch (createError) {
      endRun({ error: toEngineError(createError) });
      return;
    }
    setState({ engineKind: 'standard', fellBack: true });
    await launch(standard, forRun);
  }

  /** Back to stopped. Rows stay; open rows become final; history is saved. */
  function endRun(patch: Partial<ConversationState> = {}): void {
    run = null;
    finalizeOpenRows();
    setState({ running: false, status: 'idle', engineKind: null, partner: services.partner(), ...patch });
    flushSaves();
  }

  function showNotice(message: string): void {
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    setState({ notice: message });
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      setState({ notice: null });
    }, noticeMs);
  }

  function clearNotice(): void {
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = null;
    if (state.notice !== null) setState({ notice: null });
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  function start(): Promise<void> {
    if (state.running || current) return Promise.resolve();
    clearNotice();
    const reset: Partial<ConversationState> = { error: null, fellBack: false, needsKey: false };

    if (!services.demo && !isOnline()) {
      setState({ ...reset, error: OFFLINE_ERROR });
      return Promise.resolve();
    }

    const settings = services.settings.get();
    const partner = services.partner();
    const kind = plannedEngine(settings.engine);
    const listen = state.mode === 'listen';
    const startOptions: EngineStartOptions = {
      mode: state.mode,
      direction: listen ? 'to-home' : state.direction,
      home: services.home,
      partner,
      speechOutput: state.speechOutput,
    };

    let engine: ConversationEngine;
    try {
      // Synchronous, inside the tap.
      engine = services.createEngine(kind);
    } catch (error) {
      if (error instanceof GeminiError && error.kind === 'no-key') setState({ ...reset, needsKey: true });
      else setState({ ...reset, error: toEngineError(error) });
      return Promise.resolve();
    }

    // A new start begins a new history session.
    flushSaves();
    recorder = null;
    const thisRun: Run = { options: startOptions, choice: settings.engine, fallbackUsed: false };
    run = thisRun;
    setState({ ...reset, running: true, status: 'starting', engineKind: kind, partner });
    // `engine.start()` is called before this function returns: still inside the tap.
    return launch(engine, thisRun);
  }

  async function stop(): Promise<void> {
    const bound = current;
    if (bound) drop(bound);
    if (state.running || run) endRun();
    if (bound) await stopQuietly(bound.engine);
  }

  function setMode(mode: ConversationMode): void {
    if (state.running || mode === state.mode) return;
    if (mode === 'listen') {
      // Listen is one direction only, and speech starts off each time: headphones are optional.
      twoWayDirection = state.direction;
      setState({ mode, direction: 'to-home', speechOutput: false });
    } else {
      setState({ mode, direction: twoWayDirection, speechOutput: services.settings.get().speechOutput });
    }
  }

  function setDirection(direction: Direction): void {
    if (state.mode === 'listen' || direction === state.direction) return;
    setState({ direction });
    if (run) run.options.direction = direction;
    current?.engine.setDirection(direction);
  }

  function setSpeechOutput(on: boolean): void {
    if (on === state.speechOutput) return;
    setState({ speechOutput: on });
    if (run) run.options.speechOutput = on;
    current?.engine.setSpeechOutput(on);
  }

  function endTurn(): void {
    current?.engine.endTurn();
  }

  function clear(): void {
    records = [];
    byId.clear();
    bySource.clear();
    recorder = null; // the next row begins a new history session
    commitRows();
  }

  function syncFromSettings(settings: Settings): void {
    const speechChanged = settings.speechOutput !== lastSpeechSetting;
    lastSpeechSetting = settings.speechOutput;
    if (state.running) return;
    const patch: Partial<ConversationState> = {};
    const partner = services.partner();
    if (partner !== state.partner) patch.partner = partner;
    if (speechChanged && state.mode === 'two-way') patch.speechOutput = settings.speechOutput;
    if (Object.keys(patch).length > 0) setState(patch);
  }

  function attach(): () => void {
    syncFromSettings(services.settings.get());
    const unsubscribeSettings = services.settings.subscribe(syncFromSettings);
    const onPageHide = () => {
      void stop();
    };
    const target = typeof window === 'undefined' ? null : window;
    target?.addEventListener('pagehide', onPageHide);
    return () => {
      target?.removeEventListener('pagehide', onPageHide);
      unsubscribeSettings();
      void stop();
      flushSaves();
      clearNotice();
    };
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => state,
    start,
    stop,
    setMode,
    setDirection,
    setSpeechOutput,
    endTurn,
    clear,
    dismissNotice: clearNotice,
    dismissError() {
      if (state.error !== null) setState({ error: null });
    },
    attach,
  };
}
