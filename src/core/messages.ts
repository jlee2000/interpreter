import type { GeminiErrorKind, MicErrorKind } from '../contracts';
import { GeminiError, MicError } from '../contracts';

/** Plain-words explanations, shared by every screen so the same problem always reads the same. */

export const GEMINI_ERROR_TEXT: Record<GeminiErrorKind, string> = {
  'no-key': 'Add your Gemini API key in Settings first.',
  'bad-key': 'Gemini rejected this API key. Check that it was pasted completely, then test it in Settings.',
  quota: 'This key has run out of quota, or billing is not set up for it. It will not work again until that changes.',
  'rate-limit': 'Too many requests in a short time. Wait a few seconds and try again.',
  offline: 'You are offline. Translation needs an internet connection.',
  network: 'The request did not get through. Check the connection and try again.',
  'model-unavailable': 'This Gemini model is not available to this key.',
  blocked: 'Gemini declined to process this content.',
  'bad-response': 'Gemini returned something unexpected. Try again.',
  aborted: 'Cancelled.',
  unknown: 'Something went wrong. Try again.',
};

export const MIC_ERROR_TEXT: Record<MicErrorKind, string> = {
  'permission-denied':
    'Microphone access was refused. Allow the microphone for this site in the browser settings (on iPhone: Settings, Apps, Safari, Microphone), then tap Start again.',
  'no-device': 'No microphone was found on this device.',
  'insecure-context': 'The microphone only works on a secure (https) page.',
  unsupported: 'This browser cannot capture audio the way this app needs. Use a current version of Safari or Chrome.',
  interrupted: 'The microphone stopped, because of a call, another app or the screen locking. Tap Start to continue.',
  'app-updated': 'The app was updated while this page was open. Reload the page, then tap Start.',
  unknown: 'The microphone could not be started. Tap Start to try again.',
};

/** The message to show for anything thrown by a service call. */
export function describeError(error: unknown): { kind: GeminiErrorKind | MicErrorKind; message: string } {
  if (error instanceof GeminiError) return { kind: error.kind, message: GEMINI_ERROR_TEXT[error.kind] };
  if (error instanceof MicError) return { kind: error.kind, message: MIC_ERROR_TEXT[error.kind] };
  return { kind: 'unknown', message: GEMINI_ERROR_TEXT.unknown };
}
