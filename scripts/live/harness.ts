/**
 * Streams audio fixtures in real time through the real coordinator and real Live sessions,
 * in Node, and logs everything needed to judge the run afterwards. Used by AT-5
 * (tests/at/at5.ts) and the short development probe (scripts/live/probe.ts).
 *
 * The key is passed in by the caller and goes only into the session; nothing here prints,
 * logs or records it (the session never exposes the URL, and recordings hold server messages only).
 */
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { dirname } from 'node:path';
import type { ConversationRow, EngineError, LanguageCode } from '../../src/contracts';
import { Coordinator, type CoordinatorTrace } from '../../src/live/coordinator';
import { FRAME_SAMPLES, peakOf, rmsOf, SPEECH_PEAK } from '../../src/live/pcm';
import { openLiveSession, type SocketConstructor } from '../../src/live/session';
import { sanitizeMessage } from './recording';

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, Math.max(0, ms)));

export interface StreamItem {
  /** Fixture id, or `gap` for silence. */
  id: string;
  samples: Int16Array;
}

export interface PlayRecord {
  index: number;
  id: string;
  /** ms from the run's t0 when the first frame of the item was sent. */
  startT: number;
  endT: number;
}

export interface RowRecord {
  id: string;
  /** ms from t0. */
  at: number;
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  original: string;
  translation: string;
  final: boolean;
  /** ms from t0 when the row first had translation text. */
  firstTranslationT: number | null;
  /** ms from t0 when the row was finalized. */
  finalT: number | null;
}

export interface AudioRecord {
  t: number;
  target: LanguageCode;
  rowId: string;
  ms: number;
  peak: number;
}

export interface RunLog {
  /** Epoch ms of t0: the moment both sessions were ready and streaming began. */
  t0Epoch: number;
  model: string;
  connectMs: number | null;
  plays: PlayRecord[];
  rows: RowRecord[];
  audio: AudioRecord[];
  states: Array<{ t: number; state: string }>;
  traces: Array<{ t: number } & CoordinatorTrace>;
  notices: Array<{ t: number; message: string }>;
  fatal: EngineError | null;
  /** Coordinator state just before the client stopped it. */
  endState: string;
  /** Wall-clock seconds the sessions were open. */
  seconds: number;
  /** Measurements made by a scenario script (the forced-close cycles). */
  measurements: Array<Record<string, number | string | boolean | null>>;
}

export interface LiveRunOptions {
  apiKey: string;
  model: string;
  apiVersion: string;
  home: LanguageCode;
  partner: LanguageCode;
  WebSocketImpl?: SocketConstructor;
  /** JSON-lines recording of every server message and frame level. */
  recordTo?: string;
  /** Sent in every session's setup message (experiment). */
  systemInstruction?: string;
  log?: (line: string) => void;
}

/** The running conversation a scenario script drives. */
export interface LiveRun {
  readonly coordinator: Coordinator;
  readonly log: RunLog;
  /** ms since t0. */
  now(): number;
  /** Queue audio; resolves when its last frame has been sent. */
  play(item: StreamItem): Promise<PlayRecord>;
  /** Frames still queued. */
  queuedFrames(): number;
  /** Rows so far, latest state of each. */
  rows(): RowRecord[];
  /** Wait until the predicate holds (checked every 50 ms) or the timeout passes. */
  waitFor(predicate: () => boolean, timeoutMs: number): Promise<boolean>;
  mark(event: string, extra?: Record<string, unknown>): void;
}

/**
 * Open a two-way conversation, run the scenario while a frame pump sends one 100 ms frame
 * every 100 ms (queued audio, or silence when nothing is queued), then stop.
 */
export async function runLive(options: LiveRunOptions, scenario: (run: LiveRun) => Promise<void>): Promise<RunLog> {
  const say = options.log ?? (() => undefined);
  let recorder: WriteStream | null = null;
  if (options.recordTo) {
    mkdirSync(dirname(options.recordTo), { recursive: true });
    recorder = createWriteStream(options.recordTo);
  }
  const openedAt = Date.now();
  let t0 = openedAt;
  const rel = () => Date.now() - t0;
  // Recording times count from the first connection attempt, so they never go backwards.
  const record = (entry: Record<string, unknown>) =>
    recorder?.write(`${JSON.stringify({ t: Date.now() - openedAt, ...entry })}\n`);

  const log: RunLog = {
    t0Epoch: 0,
    model: options.model,
    connectMs: null,
    plays: [],
    rows: [],
    audio: [],
    states: [],
    traces: [],
    notices: [],
    fatal: null,
    endState: '',
    seconds: 0,
    measurements: [],
  };
  const rows = new Map<string, RowRecord>();
  let sessionCounter = 0;

  const coordinator = new Coordinator({
    mode: 'two-way',
    direction: 'auto',
    home: options.home,
    partner: options.partner,
    connect: (target) => {
      const sid = ++sessionCounter;
      record({ kind: 'session', target, sid, event: 'connect' });
      const session = openLiveSession({
        apiKey: options.apiKey,
        model: options.model,
        apiVersion: options.apiVersion,
        targetLanguage: target,
        ...(options.WebSocketImpl ? { WebSocketImpl: options.WebSocketImpl } : {}),
        ...(options.systemInstruction ? { systemInstruction: options.systemInstruction } : {}),
        trace: (message) => record({ kind: 'recv', target, sid, msg: sanitizeMessage(message) }),
      });
      session.onEvent((event) => {
        if (event.type === 'closed') {
          record({ kind: 'session', target, sid, event: 'closed', code: event.code, reason: event.reason });
        }
      });
      return session;
    },
  });

  const onRow = (row: ConversationRow) => {
    const t = rel();
    const previous = rows.get(row.id);
    const next: RowRecord = {
      id: row.id,
      at: previous?.at ?? row.at - t0,
      sourceLanguage: row.sourceLanguage,
      targetLanguage: row.targetLanguage,
      original: row.original,
      translation: row.translation,
      final: row.final,
      firstTranslationT: previous?.firstTranslationT ?? (row.translation ? t : null),
      finalT: row.final ? (previous?.finalT ?? t) : null,
    };
    rows.set(row.id, next);
  };

  coordinator.onEvent((event) => {
    const t = rel();
    switch (event.type) {
      case 'row':
        onRow(event.row);
        break;
      case 'audio': {
        const peak = peakOf(event.samples);
        if (peak > SPEECH_PEAK) {
          log.audio.push({ t, target: event.target, rowId: event.rowId, ms: Math.round(event.samples.length / 24), peak });
        }
        break;
      }
      case 'state':
        log.states.push({ t, state: event.state });
        say(`state ${event.state} at ${(t / 1000).toFixed(1)} s`);
        break;
      case 'trace':
        log.traces.push({ t, ...event.trace });
        if (event.trace.what !== 'attempt') {
          say(
            `trace ${event.trace.target} ${event.trace.what}${event.trace.code ? ` code ${event.trace.code}` : ''}${event.trace.ms !== undefined ? ` ${event.trace.ms} ms` : ''}${event.trace.reason ? ` ${event.trace.reason}` : ''}`,
          );
        }
        break;
      case 'notice':
        log.notices.push({ t, message: event.message });
        break;
      case 'fatal':
        log.fatal = event.error;
        say(`fatal ${event.error.kind}: ${event.error.detail ?? event.error.message}`);
        break;
    }
  });

  const ok = await coordinator.start();
  log.connectMs = Date.now() - openedAt;
  if (!ok) {
    log.seconds = (Date.now() - openedAt) / 1000;
    log.endState = coordinator.state;
    recorder?.end();
    return finish(log, rows);
  }

  // ---------- the frame pump ----------
  t0 = Date.now();
  log.t0Epoch = t0;
  record({ kind: 'mark', event: 't0', connectMs: log.connectMs });
  type Queued = { frame: Int16Array; start?: PlayRecord; end?: { play: PlayRecord; done: () => void } };
  const queue: Queued[] = [];
  const silence = new Int16Array(FRAME_SAMPLES);
  let pumping = true;
  let playIndex = 0;
  const pump = (async () => {
    let n = 0;
    while (pumping) {
      const due = t0 + n * 100;
      await sleep(due - Date.now());
      if (!pumping) break;
      const next = queue.shift();
      const frame = next?.frame ?? silence;
      const t = rel();
      if (next?.start) {
        next.start.startT = t;
        record({ kind: 'mark', event: 'play-start', id: next.start.id, index: next.start.index, startT: t });
      }
      coordinator.pushFrame(frame);
      record({ kind: 'frame', rms: Math.round(rmsOf(frame)) });
      if (next?.end) {
        next.end.play.endT = t + 100;
        record({ kind: 'mark', event: 'play-end', id: next.end.play.id, index: next.end.play.index, endT: t + 100 });
        next.end.done();
      }
      n++;
    }
  })();

  const run: LiveRun = {
    coordinator,
    log,
    now: rel,
    play(item) {
      const play: PlayRecord = { index: playIndex++, id: item.id, startT: -1, endT: -1 };
      log.plays.push(play);
      return new Promise((done) => {
        const count = Math.max(1, Math.ceil(item.samples.length / FRAME_SAMPLES));
        for (let i = 0; i < count; i++) {
          const frame = new Int16Array(FRAME_SAMPLES);
          frame.set(item.samples.subarray(i * FRAME_SAMPLES, (i + 1) * FRAME_SAMPLES));
          const entry: Queued = { frame };
          if (i === 0) {
            entry.start = play;
            record({ kind: 'mark', event: 'play-queued', id: item.id, index: play.index });
          }
          if (i === count - 1) entry.end = { play, done: () => done(play) };
          queue.push(entry);
        }
      });
    },
    queuedFrames: () => queue.length,
    rows: () => [...rows.values()],
    async waitFor(predicate, timeoutMs) {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        if (predicate()) return true;
        if (log.fatal) return false;
        await sleep(50);
      }
      return predicate();
    },
    mark(event, extra = {}) {
      record({ kind: 'mark', event, ...extra });
    },
  };

  try {
    await scenario(run);
  } finally {
    log.endState = coordinator.state;
    pumping = false;
    await pump;
    coordinator.stop();
    log.seconds = (Date.now() - openedAt) / 1000;
    await new Promise<void>((done) => (recorder ? recorder.end(done) : done()));
  }
  return finish(log, rows);
}

function finish(log: RunLog, rows: Map<string, RowRecord>): RunLog {
  log.rows = [...rows.values()].sort((a, b) => a.at - b.at);
  return log;
}

/** Split a fixture's samples into a stream item. */
export function silenceItem(ms: number): StreamItem {
  return { id: 'gap', samples: new Int16Array(Math.round((ms / 1000) * 16000)) };
}
