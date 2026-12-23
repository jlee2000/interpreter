/**
 * Recordings of Live server messages, and an offline replay of them through the real
 * session code and coordinator, so row building can be iterated on without streaming.
 *
 * Recording format (JSON lines, `t` in ms from the start of the recording):
 *   { t, kind: 'recv', target, sid, msg }     a server message; audio data replaced by { bytes, peak, rms }
 *   { t, kind: 'session', target, sid, event, code?, reason? }
 *   { t, kind: 'mark', event, ... }           what the client was streaming
 * The research probe logs in docs/experiments/live-*.jsonl ({ t, s, dir, msg }) load too.
 */
import { readFileSync } from 'node:fs';
import type { ConversationMode, ConversationRow, Direction, LanguageCode } from '../../src/contracts';
import { ManualClock } from '../../src/live/clock';
import { Coordinator, type CoordinatorEvent, type CoordinatorTimings } from '../../src/live/coordinator';
import { base64ToInt16, peakOf, rmsOf } from '../../src/live/pcm';
import { openLiveSession, type SocketLike } from '../../src/live/session';

export type RecordingEntry =
  | { t: number; kind: 'recv'; target: LanguageCode; sid?: number; msg: unknown }
  | { t: number; kind: 'session'; target: LanguageCode; sid?: number; event: string; code?: number; reason?: string }
  | { t: number; kind: 'mark'; event: string; [key: string]: unknown }
  /** One microphone frame sent to the sessions, by level. */
  | { t: number; kind: 'frame'; rms: number };

/** Replace inline audio data by its size and level, so a recording stays small. */
export function sanitizeMessage(message: unknown): unknown {
  return JSON.parse(
    JSON.stringify(message, (key, value: unknown) => {
      if (key === 'inlineData' && value && typeof value === 'object' && typeof (value as { data?: unknown }).data === 'string') {
        const inline = value as { mimeType?: string; data: string };
        const samples = base64ToInt16(inline.data);
        return { mimeType: inline.mimeType, bytes: samples.length * 2, peak: peakOf(samples), rms: Math.round(rmsOf(samples)) };
      }
      return value;
    }),
  ) as unknown;
}

/** Load a recording in either format. */
export function loadRecording(path: string): RecordingEntry[] {
  const entries: RecordingEntry[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const record = JSON.parse(line) as Record<string, unknown>;
    if (typeof record.kind === 'string') {
      entries.push(record as unknown as RecordingEntry);
      continue;
    }
    // research probe format
    const t = Number(record.t ?? 0);
    const target = String(record.s ?? '');
    if (record.dir === 'recv') entries.push({ t, kind: 'recv', target, msg: record.msg });
    else if (record.dir === 'mark') entries.push({ t, kind: 'mark', event: String(record.event), ...record });
    else if (record.dir === 'event') {
      entries.push({
        t,
        kind: 'session',
        target,
        event: String(record.event),
        ...(typeof record.code === 'number' ? { code: record.code } : {}),
        ...(typeof record.reason === 'string' ? { reason: record.reason } : {}),
      });
    }
  }
  return entries.sort((a, b) => a.t - b.t);
}

/**
 * What was played when, in ms from the recording's `t0` mark: from the `play-start` and
 * `play-end` marks the harness writes, or, for older recordings, by counting frames against
 * the schedule that was streamed (`items`: what was queued, in order, and its length in frames).
 */
export function playsFromRecording(
  entries: RecordingEntry[],
  items?: Array<{ id: string; frames: number }>,
): Array<{ index: number; id: string; startT: number; endT: number }> {
  const t0 = (entries.find((e) => e.kind === 'mark' && e.event === 't0') as { t: number } | undefined)?.t ?? 0;
  const marked = entries.filter((e): e is Extract<RecordingEntry, { kind: 'mark' }> => e.kind === 'mark' && e.event === 'play-start');
  if (marked.length > 0) {
    return marked.map((start) => {
      const end = entries.find((e) => e.kind === 'mark' && e.event === 'play-end' && e.index === start.index) as { endT?: number } | undefined;
      return { index: Number(start.index), id: String(start.id), startT: Number(start.startT), endT: Number(end?.endT ?? start.startT) };
    });
  }
  if (!items) return [];
  const frames = entries.filter((e) => e.kind === 'frame' && e.t >= t0).map((e) => e.t - t0);
  const out: Array<{ index: number; id: string; startT: number; endT: number }> = [];
  let k = 0;
  items.forEach((item, index) => {
    const startT = frames[k];
    const last = frames[k + item.frames - 1];
    if (startT !== undefined && last !== undefined) out.push({ index, id: item.id, startT, endT: last + 100 });
    k += item.frames;
  });
  return out;
}

/** Rebuild a sanitized audio part: the right length, with its recorded peak in it. */
function replayAudio(inline: Record<string, unknown>): Int16Array | null {
  const bytes = Number(inline.bytes ?? 0);
  if (!bytes) return typeof inline.data === 'string' ? base64ToInt16(inline.data) : null;
  const samples = new Int16Array(Math.floor(bytes / 2));
  if (samples.length > 0) samples[0] = Math.min(32767, Number(inline.peak ?? 0));
  return samples;
}

export interface ReplayOptions {
  mode?: ConversationMode;
  direction?: Direction;
  home: LanguageCode;
  partner: LanguageCode;
  timings?: Partial<CoordinatorTimings>;
  /** Keep replaying this long after the last recorded message. */
  tailMs?: number;
}

export interface ReplayResult {
  /** Last state of every emitted row, ordered by when it began; `at` is ms from the recording start. */
  rows: ConversationRow[];
  /** Every coordinator event with its time from the recording start. */
  events: Array<{ t: number; event: CoordinatorEvent }>;
  /** Translated audio kept per row: number of chunks and seconds. */
  audio: Record<string, { chunks: number; seconds: number; firstT: number; target: LanguageCode }>;
  marks: Array<Extract<RecordingEntry, { kind: 'mark' }>>;
}

const frames = new Map<number, Int16Array>();
/** A 100 ms frame at this RMS level (constant samples). */
function levelFrame(rms: number): Int16Array {
  const level = Math.max(0, Math.min(32767, Math.round(rms)));
  let frame = frames.get(level);
  if (!frame) {
    frame = new Int16Array(1600).fill(level);
    frames.set(level, frame);
  }
  return frame;
}

/**
 * Research logs have no frame levels, only stream marks: speech while a WAV file was
 * streaming, silence otherwise. Recordings that log frames are used as they are.
 */
function framesFromMarks(entries: RecordingEntry[]): RecordingEntry[] {
  if (entries.some((entry) => entry.kind === 'frame')) return [];
  const out: RecordingEntry[] = [];
  const seen = new Set<number>();
  let speechFrom: number | null = null;
  for (const entry of entries) {
    if (entry.kind !== 'mark') continue;
    const what = String(entry.what ?? '');
    if (entry.event === 'stream-start' && what.endsWith('.wav')) speechFrom = entry.t;
    if (entry.event === 'stream-end' && what.endsWith('.wav') && speechFrom !== null) {
      for (let t = speechFrom, i = 0; t < entry.t; t += 100, i++) {
        const slot = Math.round(t / 100);
        if (seen.has(slot)) continue;
        seen.add(slot);
        // Words with short dips between them, as real speech has.
        out.push({ t, kind: 'frame', rms: i % 5 === 4 ? 100 : 3000 });
      }
      speechFrom = null;
    }
  }
  return out;
}

/** Feed a recording through the real session parser and coordinator on a manual clock. */
export function replay(entries: RecordingEntry[], options: ReplayOptions): ReplayResult {
  const epoch = Date.UTC(2026, 0, 1);
  const clock = new ManualClock(epoch);
  const sockets = new Map<LanguageCode, ReplaySocket>();

  class ReplaySocket implements SocketLike {
    readyState = 0;
    binaryType = 'blob';
    onopen: ((event: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    constructor(_url: string) {
      clock.setTimeout(() => {
        this.readyState = 1;
        this.onopen?.({});
      }, 0);
    }
    send(data: string): void {
      const parsed = JSON.parse(data) as { setup?: { generationConfig?: { translationConfig?: { targetLanguageCode?: string } } } };
      const target = parsed.setup?.generationConfig?.translationConfig?.targetLanguageCode;
      if (target) sockets.set(target, this);
    }
    close(code = 1000, reason = ''): void {
      if (this.readyState >= 2) return;
      this.readyState = 3;
      clock.setTimeout(() => this.onclose?.({ code, reason }), 0);
    }
    deliver(message: unknown): void {
      if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify(message) });
    }
  }

  const coordinator = new Coordinator({
    mode: options.mode ?? 'two-way',
    direction: options.direction ?? 'auto',
    home: options.home,
    partner: options.partner,
    clock,
    // A replay cannot open a real replacement session, so the stall watchdog is off: the
    // recorded stream simply continues in the session it came from.
    timings: { attemptTimeoutMs: 60_000, raceAfterMs: 60_000, stallMs: Number.POSITIVE_INFINITY, ...options.timings },
    connect: (target) =>
      openLiveSession({
        apiKey: 'replay-not-a-key',
        model: 'replay',
        apiVersion: 'v1beta',
        targetLanguage: target,
        WebSocketImpl: ReplaySocket,
        audioDecoder: replayAudio,
      }),
  });
  const result: ReplayResult = { rows: [], events: [], audio: {}, marks: [] };
  const latest = new Map<string, ConversationRow>();
  coordinator.onEvent((event) => {
    const t = clock.now() - epoch;
    result.events.push({ t, event });
    if (event.type === 'row') latest.set(event.row.id, { ...event.row, at: event.row.at - epoch });
    if (event.type === 'audio') {
      const entry = (result.audio[event.rowId] ??= { chunks: 0, seconds: 0, firstT: t, target: event.target });
      entry.chunks += 1;
      entry.seconds += event.samples.length / 24000;
    }
  });
  void coordinator.start();
  let last = 0;
  const all = [...entries, ...framesFromMarks(entries)].sort((a, b) => a.t - b.t);
  for (const entry of all) {
    clock.advanceTo(epoch + entry.t);
    last = entry.t;
    if (entry.kind === 'mark') result.marks.push(entry);
    if (entry.kind === 'frame') coordinator.pushFrame(levelFrame(entry.rms));
    if (entry.kind !== 'recv') continue;
    sockets.get(entry.target)?.deliver(entry.msg);
  }
  clock.advanceTo(epoch + last + (options.tailMs ?? 10_000));
  coordinator.stop();
  result.rows = [...latest.values()].sort((a, b) => a.at - b.at);
  return result;
}
