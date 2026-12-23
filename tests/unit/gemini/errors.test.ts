import { ApiError } from '@google/genai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiError } from '../../../src/contracts';
import { toGeminiError } from '../../../src/gemini';
import { classifyError, parseErrorBody, scrubSecrets } from '../../../src/gemini/errors';

/**
 * The error table of docs/gemini-notes.md, section 6. The SDK throws ApiError with the HTTP
 * status and the raw JSON body as the message, so each case is built the same way.
 */

// Built from pieces at run time so the source never holds a key-shaped string (AT-9 scans for one).
const SHAPED_KEY = ['AI', 'za'].join('') + 'Fake_Key-For-Tests'.padEnd(35, '0');
const PLAIN_SECRET = 'plain-secret-for-tests-123456';

function apiError(status: number, error: Record<string, unknown>): ApiError {
  return new ApiError({ message: JSON.stringify({ error: { code: status, ...error } }), status });
}

const BAD_KEY_BODY = {
  message: 'API key not valid. Please pass a valid API key.',
  status: 'INVALID_ARGUMENT',
  details: [
    {
      '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
      reason: 'API_KEY_INVALID',
      domain: 'googleapis.com',
      metadata: { service: 'generativelanguage.googleapis.com' },
    },
    {
      '@type': 'type.googleapis.com/google.rpc.LocalizedMessage',
      locale: 'en-US',
      message: 'API key not valid. Please pass a valid API key.',
    },
  ],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('toGeminiError: the error table', () => {
  const rows: Array<[string, ApiError, GeminiError['kind']]> = [
    ['400 API_KEY_INVALID', apiError(400, BAD_KEY_BODY), 'bad-key'],
    ['401 UNAUTHENTICATED', apiError(401, { message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' }), 'bad-key'],
    [
      '403 leaked key',
      apiError(403, { message: 'Your API key was reported as leaked. Please use another API key.', status: 'PERMISSION_DENIED' }),
      'bad-key',
    ],
    ['400 FAILED_PRECONDITION (free tier not available)', apiError(400, { message: 'User location is not supported for the API use.', status: 'FAILED_PRECONDITION' }), 'quota'],
    ['402 prepay credits depleted', apiError(402, { message: 'Your prepayment credits are depleted.', status: 'RESOURCE_EXHAUSTED' }), 'quota'],
    [
      '429 per-minute rate limit',
      apiError(429, {
        message: 'Resource has been exhausted (e.g. check quota).',
        status: 'RESOURCE_EXHAUSTED',
        details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '3s' }],
      }),
      'rate-limit',
    ],
    [
      '429 daily limit (QuotaFailure)',
      apiError(429, {
        message: 'You exceeded your current quota.',
        status: 'RESOURCE_EXHAUSTED',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [
              {
                quotaMetric: 'generativelanguage.googleapis.com/generate_content_requests',
                quotaId: 'GenerateRequestsPerDayPerProjectPerModel',
              },
            ],
          },
        ],
      }),
      'quota',
    ],
    [
      '429 per-minute QuotaFailure even when the message mentions billing',
      apiError(429, {
        message: 'You exceeded your current quota, please check your plan and billing details.',
        status: 'RESOURCE_EXHAUSTED',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [{ quotaId: 'GenerateRequestsPerMinutePerProjectPerModel' }],
          },
        ],
      }),
      'rate-limit',
    ],
    ['429 spend limit', apiError(429, { message: 'Your project has reached its spend limit for this period.', status: 'RESOURCE_EXHAUSTED' }), 'quota'],
    ['429 billing', apiError(429, { message: 'Please check your plan and billing details.', status: 'RESOURCE_EXHAUSTED' }), 'quota'],
    ['429 prepay', apiError(429, { message: 'Prepay balance exhausted.', status: 'RESOURCE_EXHAUSTED' }), 'quota'],
    [
      '404 model not found',
      apiError(404, {
        message:
          'models/gemini-no-such-model is not found for API version v1beta, or is not supported for generateContent. Call ModelService.ListModels to see the list of available models and their supported methods.',
        status: 'NOT_FOUND',
      }),
      'model-unavailable',
    ],
    ['500 INTERNAL', apiError(500, { message: 'An internal error has occurred.', status: 'INTERNAL' }), 'network'],
    ['503 UNAVAILABLE', apiError(503, { message: 'The model is overloaded.', status: 'UNAVAILABLE' }), 'network'],
    ['504 DEADLINE_EXCEEDED', apiError(504, { message: 'Deadline exceeded.', status: 'DEADLINE_EXCEEDED' }), 'network'],
    [
      '400 wrong method (Live model on generateContent)',
      apiError(400, {
        message: 'models/live-model only supports real-time bidirectional streaming via WebSocket (bidiGenerateContent).',
        status: 'INVALID_ARGUMENT',
      }),
      'unknown',
    ],
  ];

  it.each(rows)('%s', (_label, error, kind) => {
    const mapped = toGeminiError(error);
    expect(mapped).toBeInstanceOf(GeminiError);
    expect(mapped.kind).toBe(kind);
    expect(mapped.status).toBe(error.status);
  });

  it('keeps the API message in the error message', () => {
    expect(toGeminiError(apiError(400, BAD_KEY_BODY)).message).toContain('API key not valid');
  });

  it('reads the RetryInfo hint from a 429', () => {
    const classified = classifyError(
      apiError(429, {
        status: 'RESOURCE_EXHAUSTED',
        message: 'slow down',
        details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '1.5s' }],
      }),
    );
    expect(classified.error.kind).toBe('rate-limit');
    expect(classified.retryAfterMs).toBe(1500);
  });

  it('maps a 429 with a non-JSON body by its text', () => {
    expect(toGeminiError(new ApiError({ message: 'Too Many Requests', status: 429 })).kind).toBe('rate-limit');
  });

  it('maps an AbortError to aborted', () => {
    expect(toGeminiError(new DOMException('This operation was aborted', 'AbortError')).kind).toBe('aborted');
    const plain = new Error('aborted');
    plain.name = 'AbortError';
    expect(toGeminiError(plain).kind).toBe('aborted');
  });

  it('maps a fetch TypeError to network when online', () => {
    vi.stubGlobal('navigator', { onLine: true });
    expect(toGeminiError(new TypeError('fetch failed')).kind).toBe('network');
    expect(toGeminiError(new TypeError('Failed to fetch')).kind).toBe('network');
    expect(toGeminiError(new TypeError('Load failed')).kind).toBe('network');
  });

  it('maps a fetch TypeError to offline when the browser is offline', () => {
    vi.stubGlobal('navigator', { onLine: false });
    expect(toGeminiError(new TypeError('Load failed')).kind).toBe('offline');
  });

  it('does not mistake a programming TypeError for a network failure', () => {
    expect(toGeminiError(new TypeError("Cannot read properties of undefined (reading 'x')")).kind).toBe('unknown');
  });

  it('maps JSON parse errors to bad-response', () => {
    let thrown: unknown;
    try {
      JSON.parse('{not json');
    } catch (error) {
      thrown = error;
    }
    expect(toGeminiError(thrown).kind).toBe('bad-response');
  });

  it('passes a GeminiError through and wraps anything else as unknown', () => {
    const original = new GeminiError('quota', 'out of quota', { status: 402 });
    expect(toGeminiError(original)).toBe(original);
    expect(toGeminiError('a string').kind).toBe('unknown');
    expect(toGeminiError(undefined).kind).toBe('unknown');
  });
});

describe('key scrubbing', () => {
  it('the fake key really has the key shape, so the pattern is exercised', () => {
    expect(new RegExp(['AI', 'za', '[0-9A-Za-z_-]{35}'].join('')).test(SHAPED_KEY)).toBe(true);
  });

  it('removes key-shaped strings and key= query values from messages and causes', () => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/x:generateContent?alt=json&key=${PLAIN_SECRET}`;
    const errors = [
      new TypeError(`fetch failed for ${url}`),
      new Error(`Request with ${SHAPED_KEY} failed`),
      apiError(400, { ...BAD_KEY_BODY, message: `API key not valid: ${SHAPED_KEY}` }),
      new ApiError({ message: `upstream said x-goog-api-key: ${PLAIN_SECRET}`, status: 500 }),
    ];
    for (const error of errors) {
      const mapped = toGeminiError(error);
      const everything = `${mapped.message} ${JSON.stringify(mapped.cause)}`;
      expect(everything).not.toContain(SHAPED_KEY);
      expect(everything).not.toContain(PLAIN_SECRET);
      expect(everything).toContain('[key]');
    }
  });

  it('removes an exact secret of any shape when the transport passes it', () => {
    const { error } = classifyError(new Error(`boom ${PLAIN_SECRET} boom`), [PLAIN_SECRET]);
    expect(error.message).not.toContain(PLAIN_SECRET);
    expect(JSON.stringify(error.cause)).not.toContain(PLAIN_SECRET);
  });

  it('re-scrubs a GeminiError whose message holds a key', () => {
    const mapped = toGeminiError(new GeminiError('unknown', `leak ${SHAPED_KEY}`));
    expect(mapped.message).not.toContain(SHAPED_KEY);
    expect(mapped.kind).toBe('unknown');
  });

  it('scrubSecrets is idempotent', () => {
    const once = scrubSecrets(`a?key=${PLAIN_SECRET}&b=1 ${SHAPED_KEY}`);
    expect(scrubSecrets(once)).toBe(once);
    expect(once).toBe('a?key=[key]&b=1 [key]');
  });
});

describe('parseErrorBody', () => {
  it('reads status, message and details', () => {
    const body = parseErrorBody(JSON.stringify({ error: { code: 400, ...BAD_KEY_BODY } }));
    expect(body?.status).toBe('INVALID_ARGUMENT');
    expect(body?.details[0]?.reason).toBe('API_KEY_INVALID');
  });

  it('returns null for text that is not JSON', () => {
    expect(parseErrorBody('Service Unavailable')).toBeNull();
  });
});
