/**
 * Runs the Live sessions of one conversation: one session per target language (two in
 * two-way mode, one in Listen mode), all fed from the same microphone frames.
 *
 * Pure logic over injected session factories and an injected clock: no DOM, no timers of
 * its own. Responsibilities: routing frames, building rows (rows.ts), keeping translated
 * audio that has speech in it (trim.ts), and keeping every session connected.
 */
import type { ConversationMode, ConversationRow, Direction, EngineError, LanguageCode, Unsubscribe } from '../contracts';
import { ActivityMeter } from './activity';
import { every, systemClock, type Clock } from './clock';
import { classifyClose, MESSAGES } from './errors';
import { zeroFrame } from './pcm';
import { RowTracker, type RowTimings } from './rows';
import type { LiveSession, LiveSessionEvent } from './session';
import { PhraseTrimmer } from './trim';
import { primaryLanguage } from './text';

export type SessionFactory = (target: LanguageCode) => LiveSession;

export interface CoordinatorTimings {
  /** Start a second, raced connection when the first has not completed setup by then. */
  raceAfterMs: number;
  /** An attempt that has not completed setup by then has failed. */
  attemptTimeoutMs: number;
  /**
   * Wait before connection round n+1 after n failed rounds (index n). The first round never
   * waits. With the network up but unusable (every socket failing at once), the three rounds
   * span about 7 s; with sockets that hang until their deadline, about 30 s.
   */
  backoffMs: number[];
  /** This many failed rounds in a row (while the device reports itself online) end the run with `live-unavailable`. */
  maxFailures: number;
  /** While the device reports itself offline no attempts are spent; after this long offline the run ends. */
  offlineGiveUpMs: number;
  /** A session that stays up this long resets the failure count. */
  healthyAfterMs: number;
  /** After a goAway swap, the old session gets silence this long so its last translation finishes. */
  drainMs: number;
  /**
   * A session that has sent no transcript and no bookkeeping message for this long while
   * receiving audio has stalled: it is replaced like a goAway. Healthy sessions were measured
   * at up to 25 s between such messages; a stalled one sent only silent audio for 137 s.
   */
  stallMs: number;
  /** How often rows are checked for closing. */
  tickMs: number;
  rows: Partial<RowTimings>;
}

export const DEFAULT_COORDINATOR_TIMINGS: CoordinatorTimings = {
  raceAfterMs: 1000,
  attemptTimeoutMs: 7000,
  backoffMs: [0, 2000, 5000],
  maxFailures: 3,
  offlineGiveUpMs: 30000,
  healthyAfterMs: 10000,
  drainMs: 4000,
  stallMs: 30000,
  tickMs: 250,
  rows: {},
};

export type CoordinatorState = 'connecting' | 'listening' | 'reconnecting' | 'stopped';

/** Lifecycle facts for logs and the acceptance test. Never holds the key. */
export interface CoordinatorTrace {
  target: LanguageCode;
  what:
    | 'attempt'
    | 'race'
    | 'ready'
    | 'closed'
    | 'goAway'
    | 'stalled'
    | 'retry-wait'
    | 'offline'
    | 'online'
    | 'gave-up'
    | 'drained'
    | 'killed';
  attempt?: number;
  ms?: number;
  code?: number;
  reason?: string;
}

export type CoordinatorEvent =
  | { type: 'state'; state: CoordinatorState }
  | { type: 'row'; row: ConversationRow }
  /** Translated audio with speech in it, in arrival order. */
  | { type: 'audio'; rowId: string; rowAt: number; target: LanguageCode; samples: Int16Array }
  /** The run cannot continue. Nothing follows this event. */
  | { type: 'fatal'; error: EngineError }
  | { type: 'notice'; message: string }
  | { type: 'trace'; trace: CoordinatorTrace };

/** Whether the device says it has a network (`navigator.onLine` and the `online` event in a browser). */
export interface NetworkStatus {
  /** False only while the device reports itself offline. */
  isOnline(): boolean;
  /** Called when the device reports itself online again. */
  onOnline(listener: () => void): Unsubscribe;
}

export interface CoordinatorOptions {
  mode: ConversationMode;
  direction: Direction;
  home: LanguageCode;
  partner: LanguageCode;
  connect: SessionFactory;
  clock?: Clock;
  timings?: Partial<CoordinatorTimings>;
  /** Absent where the platform has no such signal (Node): then the device counts as online. */
  network?: NetworkStatus;
}

interface Attempt {
  n: number;
  session: LiveSession;
  startedAt: number;
  timer: unknown;
  unsubscribe: Unsubscribe;
}

interface Slot {
  target: LanguageCode;
  role: 'home' | 'partner';
  active: LiveSession | null;
  activeUnsubscribe: Unsubscribe | null;
  activeSince: number;
  /** Last transcript or bookkeeping message from the active session. */
  lastProgressAt: number;
  everReady: boolean;
  round: { attempts: Attempt[]; raceTimer: unknown } | null;
  retryTimer: unknown;
  healthyTimer: unknown;
  failures: number;
  lastFailure: string;
  attemptCount: number;
  /** A replaced session draining on silence; it keeps its own trimmer so the two audio streams never mix. */
  draining: Array<{ session: LiveSession; unsubscribe: Unsubscribe; timer: unknown; trimmer: PhraseTrimmer }>;
  /** Trims the active session's audio. */
  trimmer: PhraseTrimmer;
  /** The slot lost its session unexpectedly and has not recovered yet. */
  lost: boolean;
}

export class Coordinator {
  private readonly clock: Clock;
  private readonly timings: CoordinatorTimings;
  private readonly connect: SessionFactory;
  private readonly network: NetworkStatus | undefined;
  /** Slots waiting for the device to come back online, since when, and the give-up timer. */
  private offline: { since: number; timer: unknown; unsubscribe: Unsubscribe; slots: Set<Slot> } | null = null;
  private readonly mode: ConversationMode;
  private readonly home: LanguageCode;
  private readonly partner: LanguageCode;
  private direction: Direction;
  private readonly slots: Slot[];
  private readonly rows: RowTracker;
  private readonly listeners = new Set<(event: CoordinatorEvent) => void>();
  private currentState: CoordinatorState = 'connecting';
  private started = false;
  private finished = false;
  private stopTick: (() => void) | null = null;
  private readyWaiters: Array<(ok: boolean) => void> = [];
  private hadOutage = false;
  /** Speech near the phone, from the frames themselves: keeps a stalled row open while the speaker talks. */
  private readonly meter = new ActivityMeter();
  private readonly localSpeech = { lastAt: Number.NEGATIVE_INFINITY, burstStart: Number.NEGATIVE_INFINITY };

  constructor(options: CoordinatorOptions) {
    this.clock = options.clock ?? systemClock;
    this.timings = { ...DEFAULT_COORDINATOR_TIMINGS, ...options.timings };
    this.connect = options.connect;
    this.network = options.network;
    this.mode = options.mode;
    this.home = options.home;
    this.partner = options.partner;
    this.direction = options.mode === 'listen' ? 'to-home' : options.direction;
    const makeSlot = (target: LanguageCode, role: Slot['role']): Slot => ({
      target,
      role,
      active: null,
      activeUnsubscribe: null,
      activeSince: 0,
      lastProgressAt: 0,
      everReady: false,
      round: null,
      retryTimer: null,
      healthyTimer: null,
      failures: 0,
      lastFailure: '',
      attemptCount: 0,
      draining: [],
      trimmer: new PhraseTrimmer(),
      lost: false,
    });
    // Two-way: one session translating into the partner language, one into the home language.
    this.slots =
      options.mode === 'two-way'
        ? [makeSlot(options.partner, 'partner'), makeSlot(options.home, 'home')]
        : [makeSlot(options.home, 'home')];
    this.rows = new RowTracker({
      slots: this.slots.map((slot) => ({
        target: slot.target,
        assumedSource: slot.role === 'home' ? this.partner : this.home,
        accepts: this.acceptsFor(slot.role),
      })),
      timings: this.timings.rows,
      onRow: (row) => this.emit({ type: 'row', row }),
    });
  }

  get state(): CoordinatorState {
    return this.currentState;
  }

  /** Targets of the sessions this run needs. */
  get targets(): LanguageCode[] {
    return this.slots.map((slot) => slot.target);
  }

  onEvent(listener: (event: CoordinatorEvent) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Open the sessions. Resolves true once every session has completed setup, false on a fatal error or stop. */
  start(): Promise<boolean> {
    if (!this.started) {
      this.started = true;
      this.emit({ type: 'state', state: 'connecting' });
      this.stopTick = every(this.clock, this.timings.tickMs, () => {
        const now = this.clock.now();
        this.rows.tick(now, this.localSpeech);
        this.watchForStalls(now);
        if (this.offline && this.network?.isOnline()) this.networkBack(); // in case the event was missed
      });
      for (const slot of this.slots) this.beginRound(slot);
    }
    if (this.finished) return Promise.resolve(false);
    if (this.currentState === 'listening') return Promise.resolve(true);
    return new Promise((resolve) => this.readyWaiters.push(resolve));
  }

  /**
   * One 100 ms microphone frame (already replaced by silence by the caller when the
   * half-duplex gate is closed). Each session gets it, or a zero-filled frame of the same
   * length when the direction excludes it. A session that is reconnecting gets nothing:
   * stale speech is worse than a gap.
   */
  pushFrame(frame: Int16Array): void {
    if (this.finished || !this.started) return;
    const now = this.clock.now();
    if (this.meter.push(frame, now)) {
      // A pause of 800 ms or more starts a new burst.
      if (now - this.localSpeech.lastAt >= 800) this.localSpeech.burstStart = now;
      this.localSpeech.lastAt = now;
    }
    const silence = zeroFrame(frame.length);
    for (const slot of this.slots) {
      if (slot.active?.ready) slot.active.sendAudio(this.routesTo(slot) ? frame : silence);
      for (const old of slot.draining) old.session.sendAudio(silence);
    }
  }

  setDirection(direction: Direction): void {
    if (this.mode === 'listen') return;
    this.direction = direction;
    for (const slot of this.slots) this.rows.setAccepts(slot.target, this.acceptsFor(slot.role));
  }

  /** Close every session with code 1000 and finalize open rows. Idempotent. */
  stop(): void {
    if (this.finished) return;
    this.teardown();
    this.rows.finalizeAll(this.clock.now());
    this.setState('stopped');
    this.listeners.clear();
  }

  /** Test hook for AT-5: drop every session's socket abruptly. */
  killSocketsForTest(): void {
    for (const slot of this.slots) {
      if (!slot.active) continue;
      this.trace({ target: slot.target, what: 'killed' });
      slot.active.kill();
    }
  }

  /** Replace a session that stopped processing audio without closing (see `stallMs`). */
  private watchForStalls(now: number): void {
    for (const slot of this.slots) {
      if (!slot.active?.ready || slot.round || now - slot.lastProgressAt < this.timings.stallMs) continue;
      this.trace({ target: slot.target, what: 'stalled', ms: now - slot.lastProgressAt });
      slot.lastProgressAt = now; // one replacement at a time
      this.beginRound(slot);
    }
  }

  // ---------- routing ----------

  private routesTo(slot: Slot): boolean {
    if (this.direction === 'auto') return true;
    return this.direction === 'to-partner' ? slot.role === 'partner' : slot.role === 'home';
  }

  /**
   * Which source languages a session turns into rows. With a forced direction the user has
   * said who is speaking, so anything not in the target counts. In `auto`, the partner-target
   * session handles only the home language (a third language would otherwise give two rows),
   * and the home-target session handles anything that is not the home language.
   */
  private acceptsFor(role: Slot['role']): (language: string) => boolean {
    const home = primaryLanguage(this.home);
    const partner = primaryLanguage(this.partner);
    if (this.mode === 'listen' || this.direction !== 'auto') {
      const target = role === 'home' ? home : partner;
      return (language) => language !== target;
    }
    return role === 'partner' ? (language) => language === home : (language) => language !== home;
  }

  // ---------- connections ----------

  private isOffline(): boolean {
    return this.network !== undefined && !this.network.isOnline();
  }

  /**
   * The device says it is offline: spend no attempts, show `reconnecting`, and try again when
   * it is back online. A phone changing networks drops for a few seconds all the time.
   */
  private waitForNetwork(slot: Slot): void {
    if (this.finished || !this.network) return;
    if (!this.offline) {
      const since = this.clock.now();
      this.offline = {
        since,
        slots: new Set(),
        unsubscribe: this.network.onOnline(() => this.networkBack()),
        timer: this.clock.setTimeout(() => {
          this.fail({
            kind: 'live-unavailable',
            message: MESSAGES.offline,
            detail: `The device reported itself offline for ${this.timings.offlineGiveUpMs} ms`,
          });
        }, this.timings.offlineGiveUpMs),
      };
    }
    if (!this.offline.slots.has(slot)) this.trace({ target: slot.target, what: 'offline' });
    this.offline.slots.add(slot);
    this.updateState();
  }

  private networkBack(): void {
    const offline = this.offline;
    if (!offline || this.finished) return;
    this.offline = null;
    this.clock.clearTimeout(offline.timer);
    offline.unsubscribe();
    for (const slot of offline.slots) {
      this.trace({ target: slot.target, what: 'online', ms: this.clock.now() - offline.since });
      this.beginRound(slot);
    }
  }

  private beginRound(slot: Slot): void {
    if (this.finished || slot.round) return;
    if (slot.retryTimer !== null) {
      this.clock.clearTimeout(slot.retryTimer);
      slot.retryTimer = null;
    }
    if (this.isOffline()) {
      this.waitForNetwork(slot);
      return;
    }
    slot.round = { attempts: [], raceTimer: null };
    const round = slot.round;
    this.launchAttempt(slot);
    round.raceTimer = this.clock.setTimeout(() => {
      round.raceTimer = null;
      if (slot.round === round && round.attempts.length === 1 && !this.finished) {
        this.trace({ target: slot.target, what: 'race' });
        this.launchAttempt(slot);
      }
    }, this.timings.raceAfterMs);
  }

  private launchAttempt(slot: Slot): void {
    const round = slot.round;
    if (!round) return;
    const n = ++slot.attemptCount;
    this.trace({ target: slot.target, what: 'attempt', attempt: n });
    let session: LiveSession;
    try {
      session = this.connect(slot.target);
    } catch (error) {
      slot.lastFailure = `could not create a session: ${error instanceof Error ? error.message : String(error)}`;
      if (round.attempts.length === 0) this.roundFailed(slot);
      return;
    }
    const attempt: Attempt = {
      n,
      session,
      startedAt: this.clock.now(),
      timer: null,
      unsubscribe: () => undefined,
    };
    attempt.timer = this.clock.setTimeout(() => {
      attempt.timer = null;
      slot.lastFailure = `setup did not complete within ${this.timings.attemptTimeoutMs} ms`;
      this.trace({ target: slot.target, what: 'closed', attempt: n, reason: 'timeout' });
      attempt.unsubscribe();
      session.close(1000, 'timeout');
      this.attemptFailed(slot, attempt);
    }, this.timings.attemptTimeoutMs);
    attempt.unsubscribe = session.onEvent((event) => this.onAttemptEvent(slot, attempt, event));
    round.attempts.push(attempt);
  }

  private onAttemptEvent(slot: Slot, attempt: Attempt, event: LiveSessionEvent): void {
    if (this.finished) return;
    if (event.type === 'opened') {
      this.win(slot, attempt);
    } else if (event.type === 'closed') {
      const ms = this.clock.now() - attempt.startedAt;
      this.trace({ target: slot.target, what: 'closed', attempt: attempt.n, code: event.code, reason: event.reason, ms });
      slot.lastFailure = `closed with code ${event.code}${event.reason ? `: ${event.reason}` : ''} before setup`;
      const verdict = classifyClose(event.code, event.reason);
      if (verdict.action !== 'retry') {
        this.fail(verdict.error);
        return;
      }
      this.attemptFailed(slot, attempt);
    }
  }

  private attemptFailed(slot: Slot, attempt: Attempt): void {
    const round = slot.round;
    if (attempt.timer !== null) this.clock.clearTimeout(attempt.timer);
    attempt.unsubscribe();
    if (!round) return;
    round.attempts = round.attempts.filter((a) => a !== attempt);
    // A raced attempt may still be on its way; the round fails only when none is left
    // and no race is pending.
    if (round.attempts.length > 0) return;
    if (round.raceTimer !== null) {
      // The first attempt failed fast: start the next try now instead of waiting for the race.
      this.clock.clearTimeout(round.raceTimer);
      round.raceTimer = null;
    }
    this.roundFailed(slot);
  }

  private roundFailed(slot: Slot): void {
    if (slot.round?.raceTimer != null) this.clock.clearTimeout(slot.round.raceTimer);
    slot.round = null;
    // A failure while the device says it is offline tells us nothing about the service.
    if (this.isOffline()) {
      this.waitForNetwork(slot);
      return;
    }
    slot.failures += 1;
    if (slot.failures >= this.timings.maxFailures) {
      this.trace({ target: slot.target, what: 'gave-up', reason: slot.lastFailure });
      this.fail({
        kind: 'live-unavailable',
        message: slot.everReady ? MESSAGES.lost : MESSAGES.unavailable,
        detail: `Live session for ${slot.target}: ${slot.failures} failed connection attempts in a row; last: ${slot.lastFailure}`,
      });
      return;
    }
    const wait = this.timings.backoffMs[Math.min(slot.failures, this.timings.backoffMs.length - 1)] ?? 0;
    this.trace({ target: slot.target, what: 'retry-wait', ms: wait });
    slot.retryTimer = this.clock.setTimeout(() => {
      slot.retryTimer = null;
      this.beginRound(slot);
    }, wait);
  }

  private win(slot: Slot, attempt: Attempt): void {
    const round = slot.round;
    if (attempt.timer !== null) this.clock.clearTimeout(attempt.timer);
    attempt.unsubscribe();
    if (round) {
      if (round.raceTimer !== null) this.clock.clearTimeout(round.raceTimer);
      for (const other of round.attempts) {
        if (other === attempt) continue;
        if (other.timer !== null) this.clock.clearTimeout(other.timer);
        other.unsubscribe();
        other.session.close(1000, 'lost the race');
      }
    }
    slot.round = null;
    const now = this.clock.now();
    this.trace({ target: slot.target, what: 'ready', attempt: attempt.n, ms: now - attempt.startedAt });

    const old = slot.active;
    const oldUnsubscribe = slot.activeUnsubscribe;
    slot.active = attempt.session;
    slot.activeSince = now;
    slot.lastProgressAt = now;
    slot.everReady = true;
    slot.lost = false;
    const session = attempt.session;
    slot.activeUnsubscribe = session.onEvent((event) => this.onSessionEvent(slot, session, event));
    if (old && oldUnsubscribe) {
      // goAway or stall swap: the old session gets silence for a while so its last translation
      // finishes. It keeps its trimmer; the new session starts with a fresh one.
      const entry = {
        session: old,
        unsubscribe: oldUnsubscribe,
        timer: null as unknown,
        trimmer: slot.trimmer,
      };
      entry.timer = this.clock.setTimeout(() => this.retire(slot, entry), this.timings.drainMs);
      slot.draining.push(entry);
    }
    slot.trimmer = new PhraseTrimmer();
    if (slot.healthyTimer !== null) this.clock.clearTimeout(slot.healthyTimer);
    slot.healthyTimer = this.clock.setTimeout(() => {
      slot.healthyTimer = null;
      if (slot.active === session) slot.failures = 0;
    }, this.timings.healthyAfterMs);
    this.updateState();
  }

  private retire(slot: Slot, entry: Slot['draining'][number]): void {
    slot.draining = slot.draining.filter((d) => d !== entry);
    entry.unsubscribe();
    entry.session.close(1000, 'replaced');
    this.trace({ target: slot.target, what: 'drained' });
  }

  private onSessionEvent(slot: Slot, session: LiveSession, event: LiveSessionEvent): void {
    if (this.finished) return;
    const now = this.clock.now();
    if ((event.type === 'input' || event.type === 'output' || event.type === 'progress') && session === slot.active) {
      slot.lastProgressAt = now;
    }
    switch (event.type) {
      case 'input':
        this.rows.input(slot.target, event.text, event.languageCode, now);
        break;
      case 'output':
        this.rows.output(slot.target, event.text, now);
        break;
      case 'progress':
        break;
      case 'audio': {
        const trimmer = session === slot.active ? slot.trimmer : slot.draining.find((d) => d.session === session)?.trimmer;
        if (!trimmer) break;
        const chunks = trimmer.push(event.samples);
        if (chunks.length === 0) break;
        const row = this.rows.audio(slot.target, now);
        if (!row) break;
        for (const samples of chunks) {
          this.emit({ type: 'audio', rowId: row.id, rowAt: row.at, target: slot.target, samples });
        }
        break;
      }
      case 'goAway':
        this.trace({ target: slot.target, what: 'goAway', ms: event.timeLeftMs ?? undefined });
        if (session === slot.active) this.beginRound(slot);
        break;
      case 'closed':
        this.onSessionClosed(slot, session, event);
        break;
      case 'opened':
        break;
    }
  }

  private onSessionClosed(slot: Slot, session: LiveSession, event: Extract<LiveSessionEvent, { type: 'closed' }>): void {
    const draining = slot.draining.find((d) => d.session === session);
    if (draining) {
      this.clock.clearTimeout(draining.timer);
      slot.draining = slot.draining.filter((d) => d !== draining);
      draining.unsubscribe();
      return;
    }
    if (session !== slot.active) return;
    const now = this.clock.now();
    this.trace({ target: slot.target, what: 'closed', code: event.code, reason: event.reason, ms: now - slot.activeSince });
    slot.activeUnsubscribe?.();
    slot.active = null;
    slot.activeUnsubscribe = null;
    slot.trimmer.reset();
    if (event.requested) return;
    const verdict = classifyClose(event.code, event.reason);
    if (verdict.action !== 'retry') {
      this.fail(verdict.error);
      return;
    }
    slot.lastFailure = `session closed with code ${event.code}${event.reason ? `: ${event.reason}` : ''}`;
    // A session that dies soon after setup counts as a failed attempt, so a server that
    // accepts and drops at once cannot keep the app reconnecting for ever (not while offline).
    if (slot.healthyTimer !== null && !this.isOffline()) {
      slot.failures += 1;
      if (slot.failures >= this.timings.maxFailures) {
        this.trace({ target: slot.target, what: 'gave-up', reason: slot.lastFailure });
        this.fail({
          kind: 'live-unavailable',
          message: MESSAGES.lost,
          detail: `Live session for ${slot.target}: dropped ${slot.failures} times in a row; last: ${slot.lastFailure}`,
        });
        return;
      }
    }
    slot.lost = true;
    this.hadOutage = true;
    this.updateState();
    this.beginRound(slot); // at once: no initial delay
  }

  // ---------- state ----------

  private updateState(): void {
    if (this.finished) return;
    const allReady = this.slots.every((slot) => slot.active?.ready);
    if (allReady) {
      if (this.currentState !== 'listening') {
        const recovered = this.hadOutage;
        this.hadOutage = false;
        this.setState('listening');
        if (recovered) this.emit({ type: 'notice', message: MESSAGES.reconnected });
        const waiters = this.readyWaiters;
        this.readyWaiters = [];
        for (const resolve of waiters) resolve(true);
      }
      return;
    }
    const anyLost = this.slots.some((slot) => slot.lost || (slot.everReady && !slot.active));
    this.setState(anyLost ? 'reconnecting' : this.currentState === 'listening' ? 'reconnecting' : 'connecting');
  }

  private setState(state: CoordinatorState): void {
    if (this.currentState === state) return;
    this.currentState = state;
    this.emit({ type: 'state', state });
  }

  private fail(error: EngineError): void {
    if (this.finished) return;
    this.teardown();
    this.rows.finalizeAll(this.clock.now());
    this.emit({ type: 'fatal', error });
    this.currentState = 'stopped';
    this.listeners.clear();
  }

  private teardown(): void {
    this.finished = true;
    this.stopTick?.();
    this.stopTick = null;
    if (this.offline) {
      this.clock.clearTimeout(this.offline.timer);
      this.offline.unsubscribe();
      this.offline = null;
    }
    for (const slot of this.slots) {
      for (const timer of [slot.retryTimer, slot.healthyTimer, slot.round?.raceTimer]) {
        if (timer != null) this.clock.clearTimeout(timer);
      }
      for (const attempt of slot.round?.attempts ?? []) {
        if (attempt.timer !== null) this.clock.clearTimeout(attempt.timer);
        attempt.unsubscribe();
        attempt.session.close(1000, 'stopped');
      }
      slot.round = null;
      slot.activeUnsubscribe?.();
      slot.active?.close(1000, 'stopped');
      slot.active = null;
      for (const old of slot.draining) {
        this.clock.clearTimeout(old.timer);
        old.unsubscribe();
        old.session.close(1000, 'stopped');
      }
      slot.draining = [];
    }
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    for (const resolve of waiters) resolve(false);
  }

  private trace(trace: CoordinatorTrace): void {
    this.emit({ type: 'trace', trace });
  }

  private emit(event: CoordinatorEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}
