import type { GeminiService, GeminiTransport, GenerateRequest, GenerateResponse, ModelConfig } from '../../src/contracts';
import { GeminiError } from '../../src/contracts';
import { MODELS, createGeminiService, createSdkTransport } from '../../src/gemini';
import { DiskCache, hashOf } from './cache';
import { getApiKey } from './env';
import { recordUsage } from './usage';

/**
 * The Gemini service for acceptance tests: the same code the app runs, with the
 * transport wrapped in a disk cache, a request log, and backoff on HTTP 429.
 */

/** Thrown once the key is out of quota. The runner marks the remaining API tests NOT RUN. */
export class QuotaExhaustedError extends Error {
  constructor(detail: string) {
    super(`Gemini quota or billing error: ${detail}`);
    this.name = 'QuotaExhaustedError';
  }
}

/** Thrown when a test needs the real API and .env has no key. */
export class NoKeyError extends Error {
  constructor() {
    super('GEMINI_API_KEY is not set in .env');
    this.name = 'NoKeyError';
  }
}

let quotaExhausted: string | null = null;
let currentSource = 'unknown';

/** Label later calls with the acceptance test that makes them. */
export function setUsageSource(source: string): void {
  currentSource = source;
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

const RATE_LIMIT_WAITS_MS = [5_000, 15_000, 30_000, 60_000, 90_000];
const NETWORK_WAITS_MS = [2_000, 5_000, 10_000];

export function createCachedTransport(inner: GeminiTransport): GeminiTransport {
  const cache = new DiskCache<GenerateResponse>('generate');
  return {
    async generate(request: GenerateRequest, signal?: AbortSignal): Promise<GenerateResponse> {
      const key = hashOf(request);
      const hit = cache.get(key);
      if (hit) {
        recordUsage({ kind: 'generate', at: new Date().toISOString(), model: request.model, cached: true, source: currentSource });
        return hit;
      }
      if (quotaExhausted) throw new QuotaExhaustedError(quotaExhausted);

      let rateLimitTries = 0;
      let networkTries = 0;
      for (;;) {
        try {
          const response = await inner.generate(request, signal);
          cache.set(key, response);
          recordUsage({
            kind: 'generate',
            at: new Date().toISOString(),
            model: request.model,
            cached: false,
            inputTokens: response.usage?.inputTokens,
            outputTokens: response.usage?.outputTokens,
            source: currentSource,
          });
          return response;
        } catch (error) {
          if (!(error instanceof GeminiError)) throw error;
          // An attempt that failed after reaching the API still used a request: log it,
          // so the usage report does not undercount. Offline and aborted calls never left.
          if (error.kind !== 'offline' && error.kind !== 'aborted' && error.kind !== 'no-key') {
            recordUsage({
              kind: 'generate',
              at: new Date().toISOString(),
              model: request.model,
              cached: false,
              failed: true,
              source: currentSource,
            });
          }
          if (error.kind === 'quota') {
            quotaExhausted = error.message;
            throw new QuotaExhaustedError(error.message);
          }
          if (error.kind === 'rate-limit') {
            const wait = RATE_LIMIT_WAITS_MS[rateLimitTries++];
            if (wait === undefined) {
              quotaExhausted = `still rate-limited after ${RATE_LIMIT_WAITS_MS.length} waits: ${error.message}`;
              throw new QuotaExhaustedError(quotaExhausted);
            }
            await sleep(wait);
            continue;
          }
          if (error.kind === 'network' || error.kind === 'bad-response') {
            const wait = NETWORK_WAITS_MS[networkTries++];
            if (wait === undefined) throw error;
            await sleep(wait);
            continue;
          }
          throw error;
        }
      }
    },
  };
}

export interface NodeGemini {
  apiKey: string;
  models: ModelConfig;
  /** Cached transport, for calls outside the service (the judge). */
  transport: GeminiTransport;
  /** The app's service on the cached transport. */
  service: GeminiService;
}

let shared: NodeGemini | null = null;

export function createNodeGemini(): NodeGemini {
  if (shared) return shared;
  const apiKey = getApiKey();
  if (!apiKey) throw new NoKeyError();
  const transport = createCachedTransport(createSdkTransport(apiKey, MODELS));
  shared = { apiKey, models: MODELS, transport, service: createGeminiService(transport, MODELS) };
  return shared;
}
