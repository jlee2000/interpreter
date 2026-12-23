import { GoogleGenAI } from '@google/genai';
import type { GeminiService, GeminiTransport, GeminiError, ModelConfig } from '../contracts';
import { toGeminiError as classify } from './errors';
import { MODELS } from './models';
import { createGeminiService as createService } from './service';
import { createTransport } from './transport';

/**
 * The Gemini module: model config, the SDK transport, and the GeminiService.
 * Other modules import only what this file exports.
 */

export { MODELS };

/** The browser and Node transport over the official SDK. */
export function createSdkTransport(apiKey: string, models: ModelConfig = MODELS): GeminiTransport {
  // One client per key. v1beta always: SDK 3.12 defaults to v1 (docs/gemini-notes.md, section 8).
  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: models.apiVersion } });
  return createTransport(ai, { secrets: [apiKey] });
}

/** The service every feature uses, built on a transport. */
export function createGeminiService(transport: GeminiTransport, models: ModelConfig = MODELS): GeminiService {
  return createService(transport, models);
}

/** Turn anything thrown by the SDK, fetch or JSON parsing into a GeminiError. */
export function toGeminiError(error: unknown): GeminiError {
  return classify(error);
}
