import type { GenerateContentConfig, GenerateContentParameters, Part } from '@google/genai';
import type { GeminiTransport, GenerateRequest, GenerateResponse } from '../contracts';
import { GeminiError } from '../contracts';
import { classifyError } from './errors';

/**
 * The SDK transport: maps a `GenerateRequest` onto `ai.models.generateContent` and back.
 * Written against the small slice of the SDK it uses, so tests can pass a fake client.
 * Runs unchanged in the browser and in Node 22.
 */

/** What the transport reads from an SDK response (`GenerateContentResponse` fits this shape). */
export interface SdkResponseLike {
  readonly text?: string | undefined;
  candidates?: Array<{ finishReason?: string }>;
  promptFeedback?: { blockReason?: string; blockReasonMessage?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

/** The part of the `GoogleGenAI` client the transport calls. */
export interface SdkClientLike {
  models: { generateContent(params: GenerateContentParameters): Promise<SdkResponseLike> };
}

export interface TransportOptions {
  /** Exact strings to scrub from every error (the key). */
  secrets?: readonly string[];
  /** Delay before the one retry after a network error or HTTP 5xx. */
  networkRetryMs?: number;
  /** Delay before the one retry after a 429, when the API sends no retry hint. */
  rateLimitRetryMs?: number;
  /** Longest wait the transport will honour from an API retry hint. */
  maxRetryWaitMs?: number;
  /** Deadline for one attempt of a request without images. */
  timeoutMs?: number;
  /** Extra time per image part, because uploading screenshots on a phone network is slow. */
  timeoutPerImageMs?: number;
  /** The longest deadline any request gets. */
  maxTimeoutMs?: number;
}

const DEFAULTS = {
  networkRetryMs: 1_000,
  rateLimitRetryMs: 2_000,
  maxRetryWaitMs: 8_000,
  timeoutMs: 45_000,
  timeoutPerImageMs: 15_000,
  maxTimeoutMs: 120_000,
};

/** The deadline for one attempt: the base, plus time for each image, within the cap. */
export function deadlineFor(
  request: GenerateRequest,
  settings: Pick<typeof DEFAULTS, 'timeoutMs' | 'timeoutPerImageMs' | 'maxTimeoutMs'> = DEFAULTS,
): number {
  const images = request.parts.filter(
    (part) => 'inlineData' in part && part.inlineData.mimeType.startsWith('image/'),
  ).length;
  // The cap never cuts a request below the base deadline.
  const cap = Math.max(settings.maxTimeoutMs, settings.timeoutMs);
  return Math.min(settings.timeoutMs + images * settings.timeoutPerImageMs, cap);
}

/** Timeout errors, so the retry loop can tell them from other network errors and not retry them. */
const TIMEOUTS = new WeakSet<GeminiError>();

function timeoutError(ms: number): GeminiError {
  const error = new GeminiError('network', `The request timed out after ${Math.round(ms / 1000)} s.`);
  TIMEOUTS.add(error);
  return error;
}

/** Finish reasons that mean the safety system withheld the answer. */
const BLOCKING_FINISH = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'IMAGE_SAFETY']);

const isOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

function abortedError(): GeminiError {
  return new GeminiError('aborted', 'The request was cancelled.');
}

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function toSdkParams(request: GenerateRequest, signal?: AbortSignal): GenerateContentParameters {
  const parts: Part[] = request.parts.map((part) =>
    'text' in part
      ? { text: part.text }
      : { inlineData: { mimeType: part.inlineData.mimeType, data: part.inlineData.data } },
  );
  const config: GenerateContentConfig = {};
  if (request.system) config.systemInstruction = request.system;
  if (request.responseSchema) {
    config.responseMimeType = 'application/json';
    config.responseJsonSchema = request.responseSchema;
  }
  if (request.temperature !== undefined) config.temperature = request.temperature;
  if (request.thinking) config.thinkingConfig = request.thinking as GenerateContentConfig['thinkingConfig'];
  if (request.maxOutputTokens !== undefined) config.maxOutputTokens = request.maxOutputTokens;
  if (signal) config.abortSignal = signal;
  return { model: request.model, contents: [{ role: 'user', parts }], config };
}

export function fromSdkResponse(response: SdkResponseLike): GenerateResponse {
  const blockReason = response.promptFeedback?.blockReason;
  if (blockReason && blockReason !== 'BLOCKED_REASON_UNSPECIFIED') {
    const why = response.promptFeedback?.blockReasonMessage;
    throw new GeminiError('blocked', `The request was blocked (${blockReason})${why ? `: ${why}` : '.'}`);
  }
  const finishReason = response.candidates?.[0]?.finishReason;
  if (finishReason && BLOCKING_FINISH.has(finishReason)) {
    throw new GeminiError('blocked', `The response was withheld (finish reason ${finishReason}).`);
  }
  let text: string | undefined;
  try {
    text = response.text;
  } catch {
    text = undefined;
  }
  if (typeof text !== 'string' || text.trim() === '') {
    throw new GeminiError(
      'bad-response',
      `The model returned no text${finishReason ? ` (finish reason ${finishReason})` : ''}.`,
    );
  }
  const meta = response.usageMetadata;
  if (!meta) return { text };
  const usage: NonNullable<GenerateResponse['usage']> = {};
  if (meta.promptTokenCount !== undefined) usage.inputTokens = meta.promptTokenCount;
  // Thinking tokens are billed as output (docs/gemini-notes.md, section 4).
  if (meta.candidatesTokenCount !== undefined || meta.thoughtsTokenCount !== undefined) {
    usage.outputTokens = (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0);
  }
  return { text, usage };
}

/**
 * A transport over any client shaped like `GoogleGenAI`.
 * Every attempt has a deadline (`deadlineFor`): on expiry the call is aborted and the request
 * rejects with `network` ("timed out"). The caller's signal still aborts it, as `aborted`.
 * One retry after a short delay for network errors and HTTP 5xx, but never after a timeout,
 * and one for a rate limit (honouring the API's retry hint up to `maxRetryWaitMs`).
 * Nothing else is retried.
 */
export function createTransport(client: SdkClientLike, options: TransportOptions = {}): GeminiTransport {
  // Merged field by field, so an option passed as undefined keeps its default.
  const settings: typeof DEFAULTS = {
    networkRetryMs: options.networkRetryMs ?? DEFAULTS.networkRetryMs,
    rateLimitRetryMs: options.rateLimitRetryMs ?? DEFAULTS.rateLimitRetryMs,
    maxRetryWaitMs: options.maxRetryWaitMs ?? DEFAULTS.maxRetryWaitMs,
    timeoutMs: options.timeoutMs ?? DEFAULTS.timeoutMs,
    timeoutPerImageMs: options.timeoutPerImageMs ?? DEFAULTS.timeoutPerImageMs,
    maxTimeoutMs: options.maxTimeoutMs ?? DEFAULTS.maxTimeoutMs,
  };
  const secrets = options.secrets ?? [];

  const once = async (request: GenerateRequest, signal?: AbortSignal): Promise<GenerateResponse> => {
    if (signal?.aborted) throw abortedError();
    if (isOffline()) throw new GeminiError('offline', 'The device is offline.');

    // One controller per attempt, combined by hand with the caller's signal: AbortSignal.any and
    // AbortSignal.timeout are missing from older iPhone Safari versions.
    const ms = deadlineFor(request, settings);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onCallerAbort: (() => void) | undefined;
    // Settles only on expiry or on the caller's abort, so a call that ignores its signal still ends.
    const stop = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(timeoutError(ms));
      }, ms);
      onCallerAbort = () => {
        controller.abort();
        reject(abortedError());
      };
      signal?.addEventListener('abort', onCallerAbort, { once: true });
    });
    try {
      const response = await Promise.race([client.models.generateContent(toSdkParams(request, controller.signal)), stop]);
      return fromSdkResponse(response);
    } finally {
      clearTimeout(timer);
      if (onCallerAbort) signal?.removeEventListener('abort', onCallerAbort);
    }
  };

  return {
    async generate(request, signal) {
      let networkRetried = false;
      let rateLimitRetried = false;
      for (;;) {
        try {
          return await once(request, signal);
        } catch (thrown) {
          if (signal?.aborted) throw abortedError();
          // A timeout is not retried: a second stall would double the wait.
          if (thrown instanceof GeminiError && TIMEOUTS.has(thrown)) throw thrown;
          const { error, retryAfterMs } = classifyError(thrown, secrets);
          if (error.kind === 'network' && !networkRetried) {
            networkRetried = true;
            await wait(settings.networkRetryMs, signal);
            continue;
          }
          if (error.kind === 'rate-limit' && !rateLimitRetried) {
            rateLimitRetried = true;
            await wait(Math.min(retryAfterMs ?? settings.rateLimitRetryMs, settings.maxRetryWaitMs), signal);
            continue;
          }
          throw error;
        }
      }
    },
  };
}
