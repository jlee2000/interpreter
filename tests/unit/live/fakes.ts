/**
 * Fakes for the Live engine tests: a scripted WebSocket server, microphone, player,
 * half-duplex gate, speech output and wake lock, all on a ManualClock. No network.
 */
import type { HalfDuplexGate, MicSource, PcmPlayer, SpeechOutput, Unsubscribe, WakeLock } from '../../../src/contracts';
import { MicError, type MicErrorKind } from '../../../src/contracts';
import type { ManualClock } from '../../../src/live/clock';
import { base64ToInt16, int16ToBase64 } from '../../../src/live/pcm';
import type { SocketConstructor, SocketLike } from '../../../src/live/session';

/** A fake key that does NOT have the shape of a real one (the repository is scanned for that shape). */
export const FAKE_KEY = 'fake-live-key-for-tests';

// ---------- WebSocket ----------

export interface SentFrame {
  t: number;
  samples: Int16Array;
  zero: boolean;
}

export class FakeSocket implements SocketLike {
  readyState = 0;
  binaryType = 'blob';
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: { code: number; reason: string; wasClean?: boolean }) => void) | null = null;
  readonly sent: string[] = [];
  readonly frames: SentFrame[] = [];
  setup: Record<string, unknown> | null = null;
  target: string | null = null;
  clientClose: { code?: number; reason?: string } | null = null;

  constructor(
    readonly url: string,
    private readonly server: FakeServer,
  ) {}

  /** Server side: accept the connection. */
  accept(): void {
    if (this.readyState !== 0) return;
    this.readyState = 1;
    this.onopen?.({});
  }

  /** Server side: send a message (object as JSON text, or raw data). */
  push(message: unknown): void {
    if (this.readyState !== 1) return;
    const data = typeof message === 'string' || message instanceof ArrayBuffer || message instanceof Blob ? message : JSON.stringify(message);
    this.onmessage?.({ data });
  }

  setupComplete(): void {
    this.push({ setupComplete: {} });
  }

  input(text: string, languageCode: string): void {
    this.push({ serverContent: { inputTranscription: { text, languageCode } } });
  }

  output(text: string, languageCode: string): void {
    this.push({ serverContent: { outputTranscription: { text, languageCode } } });
  }

  audio(samples: Int16Array): void {
    this.push({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: int16ToBase64(samples) } }] } } });
  }

  /** Server side: close the connection. */
  drop(code: number, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason, wasClean: code === 1000 });
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error('send on a socket that is not open');
    this.sent.push(data);
    const message = JSON.parse(data) as {
      setup?: Record<string, unknown> & { generationConfig?: { translationConfig?: { targetLanguageCode?: string } } };
      realtimeInput?: { audio?: { data: string; mimeType: string } };
    };
    if (message.setup) {
      this.setup = message.setup;
      this.target = message.setup.generationConfig?.translationConfig?.targetLanguageCode ?? null;
      this.server.onSetup?.(this);
    }
    const audio = message.realtimeInput?.audio;
    if (audio) {
      const samples = base64ToInt16(audio.data);
      const frame = { t: this.server.clock.now(), samples, zero: samples.every((s) => s === 0) };
      this.frames.push(frame);
      this.server.onFrame?.(this, frame);
    }
  }

  close(code?: number, reason?: string): void {
    if (this.readyState >= 2) return;
    this.clientClose = { ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) };
    this.readyState = 3;
    this.onclose?.({ code: code ?? 1005, reason: reason ?? '', wasClean: true });
  }
}

/**
 * Hands out FakeSockets. By default a socket opens on the next tick and answers the setup
 * with `setupComplete` after `setupMs`; set `onConnect` to script something else.
 */
export class FakeServer {
  readonly sockets: FakeSocket[] = [];
  setupMs = 50;
  /** Called for each new socket; return true to take over (the default handshake is skipped). */
  onConnect: ((socket: FakeSocket) => boolean | void) | null = null;
  onSetup: ((socket: FakeSocket) => void) | null = null;
  onFrame: ((socket: FakeSocket, frame: SentFrame) => void) | null = null;
  readonly Impl: SocketConstructor;

  constructor(readonly clock: ManualClock) {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const server = this;
    this.Impl = class extends FakeSocket {
      constructor(url: string) {
        super(url, server);
        server.sockets.push(this);
        if (server.onConnect?.(this)) return;
        server.clock.setTimeout(() => this.accept(), 0);
      }
    } as unknown as SocketConstructor;
    this.onSetup = (socket) => {
      this.clock.setTimeout(() => socket.setupComplete(), this.setupMs);
    };
  }

  /** Open sockets for a target, oldest first. */
  open(target: string): FakeSocket[] {
    return this.sockets.filter((s) => s.target === target && s.readyState === 1);
  }

  latest(target: string): FakeSocket | undefined {
    const list = this.sockets.filter((s) => s.target === target);
    return list[list.length - 1];
  }
}

// ---------- Audio parts ----------

export const tone = (length: number, value: number): Int16Array => new Int16Array(length).fill(value);

export class FakeMic implements MicSource {
  running = false;
  startError: MicError | null = null;
  readonly calls: string[];
  private frameListeners = new Set<(frame: Int16Array) => void>();
  private errorListeners = new Set<(error: MicError) => void>();
  private feeding: (() => void) | null = null;

  constructor(calls: string[] = []) {
    this.calls = calls;
  }

  start(): Promise<void> {
    this.calls.push('mic.start');
    if (this.startError) return Promise.reject(this.startError);
    this.running = true;
    return Promise.resolve();
  }

  stop(): void {
    this.calls.push('mic.stop');
    this.running = false;
    this.feeding?.();
    this.feeding = null;
  }

  onFrame(listener: (frame: Int16Array) => void): Unsubscribe {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  onError(listener: (error: MicError) => void): Unsubscribe {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  emit(frame: Int16Array): void {
    if (!this.running) return;
    for (const listener of [...this.frameListeners]) listener(frame);
  }

  fail(kind: MicErrorKind): void {
    for (const listener of [...this.errorListeners]) listener(new MicError(kind, `fake ${kind}`));
  }

  /** Deliver a 1600-sample frame every 100 ms from `source(t)` until stopped or `pause` says so. */
  feed(clock: ManualClock, source: (t: number) => Int16Array, pause: (t: number) => boolean = () => false): void {
    let stopped = false;
    const tick = () => {
      if (stopped) return;
      clock.setTimeout(tick, 100);
      const t = clock.now();
      if (!pause(t)) this.emit(source(t));
    };
    clock.setTimeout(tick, 100);
    this.feeding = () => {
      stopped = true;
    };
  }

  get listenerCount(): number {
    return this.frameListeners.size;
  }
}

/** Plays 24 kHz chunks on the manual clock, back to back. */
export class FakePlayer implements PcmPlayer {
  playing = false;
  readonly calls: string[];
  /** Every chunk handed to the player, with when it starts and ends playing. */
  readonly played: Array<{ start: number; end: number; samples: Int16Array }> = [];
  private listeners = new Set<(playing: boolean) => void>();
  private endAt = 0;
  private endTimer: unknown = null;

  constructor(
    private readonly clock: ManualClock,
    calls: string[] = [],
  ) {
    this.calls = calls;
  }

  unlock(): Promise<void> {
    this.calls.push('player.unlock');
    return Promise.resolve();
  }

  enqueue(chunk: Int16Array): void {
    this.calls.push('player.enqueue');
    const now = this.clock.now();
    const start = Math.max(now, this.endAt);
    const end = start + (chunk.length / 24000) * 1000;
    this.played.push({ start, end, samples: chunk });
    this.endAt = end;
    if (this.endTimer !== null) this.clock.clearTimeout(this.endTimer);
    this.endTimer = this.clock.setTimeout(() => {
      this.endTimer = null;
      this.set(false);
    }, end - now);
    this.set(true);
  }

  flush(): void {
    this.calls.push('player.flush');
    const now = this.clock.now();
    for (const item of this.played) if (item.end > now) item.end = Math.max(item.start, now);
    this.endAt = now;
    if (this.endTimer !== null) this.clock.clearTimeout(this.endTimer);
    this.endTimer = null;
    this.set(false);
  }

  /** The sample value being played at time t (0 when silent). */
  levelAt(t: number): number {
    const item = this.played.find((p) => p.start <= t && t < p.end);
    if (!item) return 0;
    const index = Math.min(item.samples.length - 1, Math.floor(((t - item.start) / 1000) * 24000));
    return item.samples[index] ?? 0;
  }

  onPlayingChange(listener: (playing: boolean) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    this.calls.push('player.close');
  }

  private set(playing: boolean): void {
    if (this.playing === playing) return;
    this.playing = playing;
    for (const listener of [...this.listeners]) listener(playing);
  }
}

/** Follows the HalfDuplexGate contract: blocked while any source plays, and for `tailMs` after. */
export class FakeGate implements HalfDuplexGate {
  readonly sources = new Set<string>();
  readonly history: Array<{ t: number; blocked: boolean }> = [];
  private tailUntil = 0;
  private tailTimer: unknown = null;
  private listeners = new Set<(blocked: boolean) => void>();
  private last = false;

  constructor(
    private readonly clock: ManualClock,
    readonly tailMs = 400,
  ) {}

  get blocked(): boolean {
    return this.sources.size > 0 || this.clock.now() < this.tailUntil;
  }

  setPlaying(source: string, playing: boolean): void {
    const had = this.sources.size > 0;
    if (playing) this.sources.add(source);
    else this.sources.delete(source);
    if (had && this.sources.size === 0) {
      this.tailUntil = this.clock.now() + this.tailMs;
      if (this.tailTimer !== null) this.clock.clearTimeout(this.tailTimer);
      this.tailTimer = this.clock.setTimeout(() => {
        this.tailTimer = null;
        this.notify();
      }, this.tailMs);
    }
    this.notify();
  }

  onChange(listener: (blocked: boolean) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  reset(): void {
    this.sources.clear();
    this.tailUntil = 0;
    if (this.tailTimer !== null) this.clock.clearTimeout(this.tailTimer);
    this.tailTimer = null;
    this.notify();
  }

  /** Time intervals [from, to) during which the gate was blocked. */
  blockedIntervals(end: number): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    let from: number | null = null;
    for (const entry of this.history) {
      if (entry.blocked && from === null) from = entry.t;
      if (!entry.blocked && from !== null) {
        out.push([from, entry.t]);
        from = null;
      }
    }
    if (from !== null) out.push([from, end]);
    return out;
  }

  private notify(): void {
    const blocked = this.blocked;
    if (blocked === this.last) return;
    this.last = blocked;
    this.history.push({ t: this.clock.now(), blocked });
    for (const listener of [...this.listeners]) listener(blocked);
  }
}

export class FakeSpeech implements SpeechOutput {
  speaking = false;
  constructor(readonly calls: string[] = []) {}
  unlock(): void {
    this.calls.push('speech.unlock');
  }
  hasVoice(): boolean {
    return true;
  }
  speak(): Promise<void> {
    this.calls.push('speech.speak');
    return Promise.resolve();
  }
  cancel(): void {
    this.calls.push('speech.cancel');
  }
  onSpeakingChange(): Unsubscribe {
    return () => undefined;
  }
}

export class FakeWakeLock implements WakeLock {
  held = false;
  constructor(readonly calls: string[] = []) {}
  acquire(): Promise<void> {
    this.calls.push('wakeLock.acquire');
    this.held = true;
    return Promise.resolve();
  }
  release(): void {
    this.calls.push('wakeLock.release');
    this.held = false;
  }
}

/** Let pending promise callbacks run (the manual clock does not do that by itself). */
export async function flushMicrotasks(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

/** Advance the clock in steps, letting promise callbacks run between steps. */
export async function advance(clock: ManualClock, ms: number, step = 50): Promise<void> {
  const end = clock.now() + ms;
  while (clock.now() < end) {
    clock.advanceTo(Math.min(end, clock.now() + step));
    await flushMicrotasks();
  }
}
