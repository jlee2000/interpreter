import type {
  ConversationEngine,
  ConversationRow,
  Direction,
  EngineEvent,
  EngineKind,
  EngineStartOptions,
  EngineStatus,
} from '../../contracts';
import { demoContent, type DemoLine } from './content';

export interface DemoEngineTiming {
  /** Time from one row to the next. Default 2000 ms. Every other delay scales with it. */
  rowIntervalMs: number;
}

/**
 * A scripted `ConversationEngine` for demo mode: no microphone, no audio, no network.
 *
 * Protocol, as in the contract: `start` emits `starting` then `listening` and resolves. Then, about
 * every `rowIntervalMs`, a row streams in (three `row` events with `final: false`, then one with
 * `final: true`), followed by `speaking` and back to `listening` when speech output is on. Two-way
 * mode alternates directions (unless a direction is forced); Listen mode is partner to home only.
 * The script plays once (six lines in two-way, four announcements in Listen); the engine then keeps
 * listening with nothing more to say, so a screen left running settles into one fixed state.
 * `stop` marks the open row final, emits `stopped` and leaves no timer running.
 */
/** Makes row ids unique across engines without reading the clock (tests freeze it). */
let engineSerial = 0;

export function createDemoEngine(kind: EngineKind, timing: DemoEngineTiming = { rowIntervalMs: 2000 }): ConversationEngine {
  engineSerial += 1;
  const serial = engineSerial;
  const interval = Math.max(10, timing.rowIntervalMs);
  const step = interval / 10;

  const listeners = new Set<(event: EngineEvent) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  let phase: 'new' | 'running' | 'stopped' = 'new';
  let options: EngineStartOptions | null = null;
  let direction: Direction = 'auto';
  let speechOutput = true;
  let status: EngineStatus = 'idle';
  let rowCount = 0;
  let dialogueIndex = 0;
  let open: ConversationRow | null = null;
  let finishStart: (() => void) | null = null;

  const emit = (event: EngineEvent) => {
    for (const listener of [...listeners]) listener(event);
  };

  const setStatus = (next: EngineStatus) => {
    if (next === status) return;
    status = next;
    emit({ type: 'status', status: next });
  };

  /** A timer that is cancelled by `stop` and never fires after it. */
  const later = (run: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (phase === 'running') run();
    }, ms);
    timers.add(timer);
  };

  const scriptLength = (start: EngineStartOptions): number => {
    const content = demoContent(start.partner.code);
    return start.mode === 'listen' ? content.announcements.length : content.dialogue.length;
  };

  const nextLine = (start: EngineStartOptions): DemoLine | null => {
    if (rowCount >= scriptLength(start)) return null;
    const content = demoContent(start.partner.code);
    if (start.mode === 'listen') {
      return content.announcements[rowCount % content.announcements.length] ?? null;
    }
    const lines = content.dialogue;
    if (lines.length === 0) return null;
    const wanted = direction === 'to-home' ? 'partner' : direction === 'to-partner' ? 'home' : null;
    for (let tries = 0; tries < lines.length; tries += 1) {
      const line = lines[dialogueIndex % lines.length];
      dialogueIndex += 1;
      if (line && (wanted === null || line.speaker === wanted)) return line;
    }
    return null;
  };

  const head = (text: string, fraction: number): string => {
    if (fraction >= 1) return text;
    const words = text.split(' ');
    if (words.length > 2) return words.slice(0, Math.max(1, Math.round(words.length * fraction))).join(' ');
    const characters = Array.from(text);
    return characters.slice(0, Math.max(1, Math.round(characters.length * fraction))).join('');
  };

  const streamRow = () => {
    const start = options;
    if (!start) return;
    const line = nextLine(start);
    if (!line) return;
    rowCount += 1;

    const fromPartner = start.mode === 'listen' || line.speaker === 'partner';
    const original = fromPartner ? line.partner : line.home;
    const translation = fromPartner ? line.home : line.partner;
    const row: ConversationRow = {
      id: `demo-row-${serial}-${rowCount}`,
      at: Date.now(),
      sourceLanguage: fromPartner ? start.partner.code : start.home.code,
      targetLanguage: fromPartner ? start.home.code : start.partner.code,
      original: '',
      translation: '',
      final: false,
    };

    const show = (originalPart: number, translationPart: number, final: boolean) => {
      const next: ConversationRow = {
        ...row,
        original: head(original, originalPart),
        translation: translationPart > 0 ? head(translation, translationPart) : '',
        final,
      };
      open = final ? null : next;
      emit({ type: 'row', row: next });
    };

    if (kind === 'standard') setStatus('translating');
    show(0.5, 0, false);
    later(() => show(1, 0, false), step);
    later(() => show(1, 0.6, false), step * 2);
    later(() => {
      show(1, 1, true);
      if (speechOutput) {
        setStatus('speaking');
        later(() => setStatus('listening'), step * 4);
      } else {
        setStatus('listening');
      }
    }, step * 3);
    if (rowCount < scriptLength(start)) later(streamRow, interval);
  };

  return {
    kind,

    start(startOptions: EngineStartOptions): Promise<void> {
      if (phase !== 'new') return Promise.resolve();
      phase = 'running';
      options = startOptions;
      direction = startOptions.mode === 'listen' ? 'to-home' : startOptions.direction;
      speechOutput = startOptions.speechOutput;
      setStatus('starting');
      return new Promise<void>((resolve) => {
        finishStart = resolve;
        later(() => {
          setStatus('listening');
          finishStart = null;
          resolve();
          later(streamRow, interval / 2);
        }, step * 2);
      });
    },

    stop(): Promise<void> {
      if (phase === 'stopped') return Promise.resolve();
      phase = 'stopped';
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      if (open) {
        const closing: ConversationRow = { ...open, final: true };
        open = null;
        emit({ type: 'row', row: closing });
      }
      setStatus('stopped');
      finishStart?.();
      finishStart = null;
      return Promise.resolve();
    },

    setDirection(next: Direction) {
      if (options?.mode === 'listen') return;
      direction = next;
    },

    setSpeechOutput(on: boolean) {
      speechOutput = on;
      if (!on && status === 'speaking') setStatus('listening');
    },

    endTurn() {
      // Rows arrive on a script; there is no turn to end.
    },

    onEvent(listener: (event: EngineEvent) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
