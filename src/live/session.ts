/**
 * One Gemini Live translation session over a raw WebSocket (decision D-015).
 *
 * Written against the standard WebSocket API so the same code runs in the browser and in
 * Node 22. The key travels only in the URL's `key` query parameter: no event, error or
 * trace record holds the URL or the key.
 */
import type { LanguageCode, Unsubscribe } from '../contracts';
import { audioMessage, liveUrl, parseServerMessage, scrubSecret, setupMessage, type ParsedServerMessage } from './protocol';

/** The part of the WebSocket API the session uses. Browsers, Node 22 and `ws` all fit. */
export interface SocketLike {
  readonly readyState: number;
  binaryType: string;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code: number; reason: string; wasClean?: boolean }) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export type SocketConstructor = new (url: string) => SocketLike;

export type LiveSessionEvent =
  /** Setup is complete: frames may be sent. */
  | { type: 'opened' }
  | { type: 'input'; text: string; languageCode: string }
  | { type: 'output'; text: string; languageCode: string }
  /** 24 kHz PCM16. Arrives continuously, silent or not. */
  | { type: 'audio'; samples: Int16Array }
  | { type: 'goAway'; timeLeftMs: number | null }
  /** A bookkeeping message: the server is still processing the audio it receives. */
  | { type: 'progress' }
  /** The socket is gone. `requested` is true when this client asked for the close. */
  | { type: 'closed'; code: number; reason: string; beforeSetup: boolean; requested: boolean };

export interface LiveSessionConfig {
  apiKey: string;
  /** Bare model ID from the model config. */
  model: string;
  apiVersion: string;
  targetLanguage: LanguageCode;
  /** Defaults to `globalThis.WebSocket`. */
  WebSocketImpl?: SocketConstructor;
  host?: string;
  /** Every parsed server message, for recordings. Never receives the URL or the key. */
  trace?: (message: unknown) => void;
  /** Turns an inline audio part into samples. The replay tool overrides it. */
  audioDecoder?: Parameters<typeof parseServerMessage>[1];
  /** Optional guidance for the translation, sent in the setup message. */
  systemInstruction?: string;
}

export interface LiveSession {
  readonly target: LanguageCode;
  /** True between `setupComplete` and the close. */
  readonly ready: boolean;
  onEvent(listener: (event: LiveSessionEvent) => void): Unsubscribe;
  /** Send one 16 kHz PCM16 frame. Returns false when the session cannot take it. */
  sendAudio(frame: Int16Array): boolean;
  close(code?: number, reason?: string): void;
  /** Test hook: drop the socket abruptly, as a network failure would. */
  kill(): void;
}

const OPEN = 1;
const CLOSING = 2;

export function openLiveSession(config: LiveSessionConfig): LiveSession {
  const scrub = (text: string) => scrubSecret(text, config.apiKey);
  const listeners = new Set<(event: LiveSessionEvent) => void>();
  let ready = false;
  let finished = false;
  let requested = false;
  // Blob data needs an await; this chain keeps messages in arrival order.
  let queue: Promise<void> | null = null;

  const emit = (event: LiveSessionEvent) => {
    for (const listener of [...listeners]) listener(event);
  };

  const finish = (code: number, reason: string) => {
    if (finished) return;
    finished = true;
    const beforeSetup = !ready;
    ready = false;
    emit({ type: 'closed', code, reason: scrub(reason), beforeSetup, requested });
  };

  const handle = (text: string) => {
    if (finished) return;
    let message: unknown;
    try {
      message = JSON.parse(text);
    } catch {
      return; // not JSON: nothing the protocol defines
    }
    config.trace?.(message);
    let parsed: ParsedServerMessage;
    try {
      parsed = parseServerMessage(message, config.audioDecoder);
    } catch {
      return;
    }
    if (parsed.setupComplete && !ready) {
      ready = true;
      emit({ type: 'opened' });
    }
    if (parsed.input) emit({ type: 'input', ...parsed.input });
    if (parsed.output) emit({ type: 'output', ...parsed.output });
    for (const samples of parsed.audio) emit({ type: 'audio', samples });
    if (parsed.goAway) emit({ type: 'goAway', timeLeftMs: parsed.goAway.timeLeftMs });
    if (parsed.progress) emit({ type: 'progress' });
  };

  const decode = (data: unknown): string | Promise<string> | null => {
    if (typeof data === 'string') return data;
    if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
    if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
    if (typeof Blob !== 'undefined' && data instanceof Blob) return data.text();
    return null;
  };

  const onData = (data: unknown) => {
    const decoded = decode(data);
    if (decoded === null) return;
    if (typeof decoded === 'string' && queue === null) {
      handle(decoded);
      return;
    }
    const previous = queue ?? Promise.resolve();
    const next = previous
      .then(() => decoded)
      .then(handle, () => undefined)
      .finally(() => {
        if (queue === next) queue = null;
      });
    queue = next;
  };

  const Impl = config.WebSocketImpl ?? (globalThis.WebSocket as unknown as SocketConstructor | undefined);
  let socket: SocketLike | null = null;
  try {
    if (!Impl) throw new Error('This environment has no WebSocket');
    socket = new Impl(liveUrl(config.apiKey, config.apiVersion, config.host));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Report asynchronously so the caller can subscribe first.
    void Promise.resolve().then(() => finish(1006, `could not open socket: ${message}`));
  }

  if (socket) {
    const ws = socket;
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => {
      if (finished) return;
      try {
        ws.send(JSON.stringify(setupMessage(config.model, config.targetLanguage, config.systemInstruction)));
      } catch {
        // the close event follows
      }
    };
    ws.onmessage = (event) => onData(event.data);
    ws.onerror = () => {
      // Browsers give no detail here; the close event that follows carries the code.
    };
    ws.onclose = (event) => {
      const settle = () => finish(event.code, event.reason ?? '');
      if (queue) void queue.then(settle);
      else settle();
    };
  }

  const detach = () => {
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
  };

  return {
    target: config.targetLanguage,
    get ready() {
      return ready && !finished;
    },
    onEvent(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sendAudio(frame) {
      if (!ready || finished || !socket || socket.readyState !== OPEN) return false;
      try {
        socket.send(audioMessage(frame));
        return true;
      } catch {
        return false;
      }
    },
    close(code = 1000, reason = '') {
      if (finished) return;
      requested = true;
      if (!socket || socket.readyState >= CLOSING) {
        detach();
        finish(code, reason);
        return;
      }
      try {
        socket.close(code, reason);
      } catch {
        detach();
        finish(code, reason);
      }
    },
    kill() {
      if (finished || !socket) return;
      const ws = socket as SocketLike & { terminate?: () => void };
      if (typeof ws.terminate === 'function') {
        ws.terminate(); // `ws` in Node: destroys the TCP socket; the close event reports 1006
        return;
      }
      // Standard API: there is no abrupt close. Stop listening, report what a dropped
      // connection reports, and let the socket go in the background.
      detach();
      finish(1006, '');
      try {
        ws.close(4000, 'killed');
      } catch {
        // already closing
      }
    },
  };
}
