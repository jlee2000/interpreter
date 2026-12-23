/**
 * What a Live socket close means, from the close codes in docs/gemini-notes.md 1.6 and
 * the reasons observed in experiments, and the plain words shown to the user. Wording shared
 * with other screens (key and microphone problems) comes from src/core/messages.
 */
import type { EngineError, MicErrorKind } from '../contracts';
import { MicError } from '../contracts';
import { GEMINI_ERROR_TEXT, MIC_ERROR_TEXT } from '../core/messages';

export type CloseVerdict =
  /** Reconnect: transport drop, server error, inactivity, unheeded goAway, anything unknown. */
  | { action: 'retry' }
  /** Stop: the key was rejected. */
  | { action: 'fatal'; error: EngineError }
  /** Stop: the request itself is wrong (bad model, bad language, region): retrying cannot help. */
  | { action: 'unavailable'; error: EngineError };

const BAD_KEY_REASON = /api[ _-]?key/i;
const BAD_KEY_WORDS = /not valid|invalid|expired|leaked|revoked/i;
const NOT_AVAILABLE_REASON = /not found|not supported|unsupported|not available|is not enabled|permission denied/i;

export const MESSAGES = {
  badKey: GEMINI_ERROR_TEXT['bad-key'],
  unavailable: 'Live translation is not available right now.',
  offline: 'You are offline. Live translation needs an internet connection.',
  lost: 'The connection to live translation was lost and could not be restored.',
  reconnected: 'The connection dropped for a moment and was restored.',
} as const;

/** `code` and `reason` from the socket's close event; `reason` already scrubbed. */
export function classifyClose(code: number, reason: string): CloseVerdict {
  const detail = `Live socket closed with code ${code}${reason ? `: ${reason}` : ''}`;
  if ((code === 1007 || code === 1008) && BAD_KEY_REASON.test(reason) && BAD_KEY_WORDS.test(reason)) {
    return { action: 'fatal', error: { kind: 'gemini', geminiError: 'bad-key', message: MESSAGES.badKey, detail } };
  }
  if (code === 1007 || NOT_AVAILABLE_REASON.test(reason)) {
    return { action: 'unavailable', error: { kind: 'live-unavailable', message: MESSAGES.unavailable, detail } };
  }
  return { action: 'retry' };
}

export function micEngineError(error: unknown, scrub: (text: string) => string): EngineError {
  const kind: MicErrorKind = error instanceof MicError ? error.kind : 'unknown';
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return { kind: 'mic', micError: kind, message: MIC_ERROR_TEXT[kind], detail: scrub(detail) };
}
