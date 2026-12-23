// STUB written by the orchestrator so the project typechecks while modules are built in parallel.
// The gemini builder replaces this file and keeps these export names and signatures.
import type { GeminiService, GeminiTransport, ModelConfig } from '../contracts';
import { GeminiError } from '../contracts';

export const MODELS: ModelConfig = {
  apiVersion: 'v1beta',
  liveTranslate: 'stub',
  text: 'stub',
  vision: 'stub',
  audio: 'stub',
  judge: 'stub',
  thinking: {},
};

/** The browser and Node transport over the official SDK. */
export function createSdkTransport(_apiKey: string, _models: ModelConfig = MODELS): GeminiTransport {
  throw new Error('src/gemini is not built yet');
}

/** The service every feature uses, built on a transport. */
export function createGeminiService(_transport: GeminiTransport, _models: ModelConfig = MODELS): GeminiService {
  throw new Error('src/gemini is not built yet');
}

/** Turn anything thrown by the SDK, fetch or JSON parsing into a GeminiError. */
export function toGeminiError(error: unknown): GeminiError {
  if (error instanceof GeminiError) return error;
  return new GeminiError('unknown', String(error));
}
