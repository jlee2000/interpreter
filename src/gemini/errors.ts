import type { GeminiErrorKind } from '../contracts';
import { GeminiError } from '../contracts';

/**
 * Turning anything thrown by the SDK, fetch or JSON parsing into a `GeminiError`.
 * The rules follow the error table in docs/gemini-notes.md, section 6. The SDK throws
 * `ApiError` with `status` set to the HTTP code and `message` set to the raw JSON body
 * as a string, so the body is parsed to read `error.status` and `error.details`.
 *
 * No message or cause produced here may contain the API key: everything is scrubbed.
 */

/** Anything shaped like a Google API key. */
const KEY_SHAPE = /AIza[0-9A-Za-z_-]{35}/g;
/** A `key=` query or form value, wherever it appears (URLs in fetch errors carry it). */
const KEY_PARAM = /(key=)[^&#\s"'<>]+/gi;
/** A key header or a JSON field named like one. */
const KEY_FIELD = /((?:x-goog-api-key|api[_-]?key)["']?\s*[:=]\s*["']?)[^"'\s,}&]+/gi;

/** Remove the key from text: known secrets first, then anything shaped like a key. */
export function scrubSecrets(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 8) out = out.split(secret).join('[key]');
  }
  return out.replace(KEY_SHAPE, '[key]').replace(KEY_PARAM, '$1[key]').replace(KEY_FIELD, '$1[key]');
}

interface ErrorDetail {
  '@type'?: unknown;
  reason?: unknown;
  retryDelay?: unknown;
  violations?: unknown;
  [field: string]: unknown;
}

export interface ApiErrorBody {
  code?: number;
  message?: string;
  status?: string;
  details: ErrorDetail[];
}

/** Parse the JSON error body the SDK puts in `ApiError.message`. Null when it is not JSON. */
export function parseErrorBody(raw: string): ApiErrorBody | null {
  const attempt = (text: string): ApiErrorBody | null => {
    try {
      let parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) parsed = parsed[0];
      if (!parsed || typeof parsed !== 'object') return null;
      const outer = parsed as Record<string, unknown>;
      const inner = (outer.error && typeof outer.error === 'object' ? outer.error : outer) as Record<string, unknown>;
      return {
        code: typeof inner.code === 'number' ? inner.code : undefined,
        message: typeof inner.message === 'string' ? inner.message : undefined,
        status: typeof inner.status === 'string' ? inner.status : undefined,
        details: Array.isArray(inner.details)
          ? inner.details.filter((d): d is ErrorDetail => !!d && typeof d === 'object')
          : [],
      };
    } catch {
      return null;
    }
  };
  const direct = attempt(raw);
  if (direct) return direct;
  const start = raw.indexOf('{');
  return start > 0 ? attempt(raw.slice(start)) : null;
}

/** "36s" or "1.5s" from `google.rpc.RetryInfo`, in milliseconds. */
function retryDelayMs(body: ApiErrorBody | null): number | undefined {
  for (const detail of body?.details ?? []) {
    if (typeof detail.retryDelay === 'string') {
      const match = /^(\d+(?:\.\d+)?)s$/.exec(detail.retryDelay.trim());
      if (match?.[1]) return Math.round(Number(match[1]) * 1000);
    }
  }
  return undefined;
}

/**
 * A 429 is a hard quota problem (retrying today will not help) when it speaks of a daily,
 * billing, spend or prepay limit. Structured `QuotaFailure` violations are read first,
 * because the free-text message may mention billing even for a per-minute limit.
 */
function isHardQuota(body: ApiErrorBody | null, raw: string): boolean {
  const ids: string[] = [];
  for (const detail of body?.details ?? []) {
    if (!Array.isArray(detail.violations)) continue;
    for (const violation of detail.violations as Array<Record<string, unknown>>) {
      ids.push(`${String(violation?.quotaId ?? '')} ${String(violation?.quotaMetric ?? '')}`);
    }
  }
  if (ids.some((id) => /per\s*day|daily/i.test(id))) return true;
  if (ids.some((id) => /per\s*(minute|second)/i.test(id))) return false;
  const text = body?.message ?? raw;
  return /daily|per[\s-]day|billing|spend|prepa(y|id)|credits?\b/i.test(text);
}

function kindForHttp(status: number, body: ApiErrorBody | null, raw: string): GeminiErrorKind {
  const reasons = (body?.details ?? []).map((detail) => detail.reason).filter((r): r is string => typeof r === 'string');
  const message = body?.message ?? raw;
  if (status === 400) {
    if (reasons.includes('API_KEY_INVALID') || /api key not valid/i.test(message)) return 'bad-key';
    if (body?.status === 'FAILED_PRECONDITION') return 'quota';
    return 'unknown';
  }
  if (status === 401 || status === 403) return 'bad-key';
  if (status === 402) return 'quota';
  if (status === 404) return 'model-unavailable';
  if (status === 429) return isHardQuota(body, raw) ? 'quota' : 'rate-limit';
  if (status >= 500 && status <= 599) return 'network';
  return 'unknown';
}

const isOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

/** fetch rejects with a TypeError whose wording differs per engine. Other TypeErrors are bugs. */
const FETCH_FAILURE = /fetch|load failed|network|connection|socket/i;

interface HttpLike {
  status: number;
  message: string;
  name?: string;
}

function isHttpError(error: unknown): error is HttpLike {
  if (!(error instanceof Error)) return false;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' && status >= 400 && status <= 599;
}

const truncate = (text: string, max = 500): string => (text.length > max ? `${text.slice(0, max)}...` : text);

export interface Classified {
  error: GeminiError;
  /** Retry hint from the API, when it sent one. */
  retryAfterMs?: number;
}

/**
 * The full classification, for the transport: the error plus the API's retry hint.
 * `secrets` are exact strings to scrub (the transport passes its key).
 */
export function classifyError(error: unknown, secrets: readonly string[] = []): Classified {
  const clean = (text: string) => scrubSecrets(text, secrets);

  if (error instanceof GeminiError) {
    const message = clean(error.message);
    if (message === error.message) return { error };
    return {
      error: new GeminiError(error.kind, message, {
        ...(error.status !== undefined ? { status: error.status } : {}),
      }),
    };
  }

  const name = error instanceof Error ? error.name : typeof error;
  const rawMessage = error instanceof Error ? error.message : String(error);
  const cause = (extra: Record<string, unknown> = {}) => ({ name, message: clean(rawMessage), ...extra });

  if (isHttpError(error)) {
    const body = parseErrorBody(error.message);
    const kind = kindForHttp(error.status, body, error.message);
    const label = body?.status ? `${error.status} ${body.status}` : String(error.status);
    const detail = body?.message ?? error.message;
    const retryAfterMs = retryDelayMs(body);
    return {
      error: new GeminiError(kind, clean(truncate(`Gemini API error ${label}: ${detail}`)), {
        status: error.status,
        cause: cause({ status: error.status }),
      }),
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }

  if (name === 'AbortError') {
    return { error: new GeminiError('aborted', 'The request was cancelled.', { cause: cause() }) };
  }
  if (name === 'TimeoutError') {
    return { error: new GeminiError('network', 'The request timed out.', { cause: cause() }) };
  }
  if (error instanceof TypeError && FETCH_FAILURE.test(rawMessage)) {
    if (isOffline()) return { error: new GeminiError('offline', 'The device is offline.', { cause: cause() }) };
    return {
      error: new GeminiError('network', clean(truncate(`The request did not get through: ${rawMessage}`)), {
        cause: cause(),
      }),
    };
  }
  if (error instanceof SyntaxError) {
    return {
      error: new GeminiError('bad-response', clean(truncate(`The response was not valid JSON: ${rawMessage}`)), {
        cause: cause(),
      }),
    };
  }
  return {
    error: new GeminiError('unknown', clean(truncate(`${name}: ${rawMessage}`)), { cause: cause() }),
  };
}

/** Turn anything thrown by the SDK, fetch or JSON parsing into a GeminiError. */
export function toGeminiError(error: unknown): GeminiError {
  return classifyError(error).error;
}
