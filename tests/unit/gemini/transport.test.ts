import type { GenerateContentParameters } from '@google/genai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GenerateRequest } from '../../../src/contracts';
import { GeminiError } from '../../../src/contracts';
import { createTransport, type SdkClientLike, type SdkResponseLike } from '../../../src/gemini/transport';

/** The SDK client replaced by a fake: what goes in, and how each kind of answer comes out. */

const constructed = vi.hoisted(() => ({ options: [] as unknown[], generate: vi.fn() }));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  class FakeGoogleGenAI {
    models = { generateContent: constructed.generate };
    constructor(options: unknown) {
      constructed.options.push(options);
    }
  }
  return { ...actual, GoogleGenAI: FakeGoogleGenAI };
});

const { ApiError } = await import('@google/genai');
const { createSdkTransport, MODELS } = await import('../../../src/gemini');

const PLAIN_SECRET = 'plain-secret-for-tests-123456';

const ok = (text: string, extra: Partial<SdkResponseLike> = {}): SdkResponseLike => ({
  text,
  candidates: [{ finishReason: 'STOP' }],
  ...extra,
});

function fakeClient(...answers: Array<SdkResponseLike | Error>) {
  const calls: GenerateContentParameters[] = [];
  const client: SdkClientLike = {
    models: {
      async generateContent(params) {
        calls.push(params);
        const next = answers.shift();
        if (!next) throw new Error('no more fake answers');
        if (next instanceof Error) throw next;
        return next;
      },
    },
  };
  return { client, calls };
}

const fast = { networkRetryMs: 0, rateLimitRetryMs: 0, maxRetryWaitMs: 0 };

const request: GenerateRequest = {
  model: 'model-x',
  system: 'system text',
  parts: [{ text: 'hello' }, { inlineData: { mimeType: 'audio/wav', data: 'AAAA' } }],
  responseSchema: { type: 'object', properties: { a: { type: 'string' } } },
  temperature: 0.2,
  thinking: { thinkingLevel: 'MINIMAL' },
  maxOutputTokens: 64,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createSdkTransport', () => {
  it('builds one GoogleGenAI client with the key and the configured API version', async () => {
    constructed.options.length = 0;
    constructed.generate.mockResolvedValue(ok('{"a":"b"}'));
    const transport = createSdkTransport(PLAIN_SECRET);
    expect(constructed.options).toEqual([{ apiKey: PLAIN_SECRET, httpOptions: { apiVersion: 'v1beta' } }]);
    await transport.generate(request);
    await transport.generate(request);
    expect(constructed.options).toHaveLength(1);
    expect(MODELS.apiVersion).toBe('v1beta');
  });

  it('scrubs its own key from errors even when it is not key-shaped', async () => {
    constructed.generate.mockRejectedValue(new Error(`exception sending request with ${PLAIN_SECRET}`));
    const transport = createSdkTransport(PLAIN_SECRET);
    const error = (await transport.generate(request).catch((e: unknown) => e)) as GeminiError;
    expect(error).toBeInstanceOf(GeminiError);
    expect(`${error.message} ${JSON.stringify(error.cause)}`).not.toContain(PLAIN_SECRET);
  });
});

describe('request mapping', () => {
  it('maps every GenerateRequest field onto generateContent', async () => {
    const { client, calls } = fakeClient(ok('{"a":"b"}'));
    const controller = new AbortController();
    await createTransport(client, fast).generate(request, controller.signal);
    expect(calls).toHaveLength(1);
    const params = calls[0]!;
    expect(params.model).toBe('model-x');
    expect(params.contents).toEqual([
      { role: 'user', parts: [{ text: 'hello' }, { inlineData: { mimeType: 'audio/wav', data: 'AAAA' } }] },
    ]);
    expect(params.config).toEqual({
      systemInstruction: 'system text',
      responseMimeType: 'application/json',
      responseJsonSchema: request.responseSchema,
      temperature: 0.2,
      thinkingConfig: { thinkingLevel: 'MINIMAL' },
      maxOutputTokens: 64,
      abortSignal: controller.signal,
    });
  });

  it('sends no JSON settings when there is no schema', async () => {
    const { client, calls } = fakeClient(ok('plain'));
    await createTransport(client, fast).generate({ model: 'm', parts: [{ text: 'x' }] });
    expect(calls[0]!.config).toEqual({});
  });
});

describe('response mapping', () => {
  it('returns the text and fills usage, counting thinking tokens as output', async () => {
    const { client } = fakeClient(
      ok('{"a":"b"}', { usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 30, thoughtsTokenCount: 5 } }),
    );
    await expect(createTransport(client, fast).generate(request)).resolves.toEqual({
      text: '{"a":"b"}',
      usage: { inputTokens: 120, outputTokens: 35 },
    });
  });

  it('maps a blocked prompt to blocked', async () => {
    const { client } = fakeClient({ text: undefined, promptFeedback: { blockReason: 'SAFETY' } });
    await expect(createTransport(client, fast).generate(request)).rejects.toMatchObject({ kind: 'blocked' });
  });

  it('maps a SAFETY finish to blocked', async () => {
    const { client } = fakeClient({ text: undefined, candidates: [{ finishReason: 'SAFETY' }] });
    await expect(createTransport(client, fast).generate(request)).rejects.toMatchObject({ kind: 'blocked' });
  });

  it('maps empty or missing text to bad-response', async () => {
    const { client } = fakeClient({ text: undefined, candidates: [{ finishReason: 'MAX_TOKENS' }] }, ok('   '));
    const transport = createTransport(client, fast);
    await expect(transport.generate(request)).rejects.toMatchObject({ kind: 'bad-response' });
    await expect(transport.generate(request)).rejects.toMatchObject({ kind: 'bad-response' });
  });

  it('maps SDK errors through toGeminiError', async () => {
    const body = JSON.stringify({
      error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] },
    });
    const { client } = fakeClient(new ApiError({ message: body, status: 400 }));
    await expect(createTransport(client, fast).generate(request)).rejects.toMatchObject({ kind: 'bad-key', status: 400 });
  });
});

describe('offline and abort', () => {
  it('rejects with offline before calling when the browser is offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const { client, calls } = fakeClient(ok('x'));
    await expect(createTransport(client, fast).generate(request)).rejects.toMatchObject({ kind: 'offline' });
    expect(calls).toHaveLength(0);
  });

  it('rejects with aborted for an already aborted signal, without calling', async () => {
    const { client, calls } = fakeClient(ok('x'));
    const controller = new AbortController();
    controller.abort();
    await expect(createTransport(client, fast).generate(request, controller.signal)).rejects.toMatchObject({
      kind: 'aborted',
    });
    expect(calls).toHaveLength(0);
  });

  it('maps an abort during the call to aborted and does not retry', async () => {
    const controller = new AbortController();
    const calls: number[] = [];
    const client: SdkClientLike = {
      models: {
        async generateContent() {
          calls.push(1);
          controller.abort();
          throw new DOMException('This operation was aborted', 'AbortError');
        },
      },
    };
    await expect(createTransport(client, fast).generate(request, controller.signal)).rejects.toMatchObject({
      kind: 'aborted',
    });
    expect(calls).toHaveLength(1);
  });

  it('stops waiting for a retry when the signal aborts', async () => {
    const controller = new AbortController();
    const { client, calls } = fakeClient(new TypeError('fetch failed'), ok('x'));
    const pending = createTransport(client, { networkRetryMs: 60_000 }).generate(request, controller.signal);
    setTimeout(() => controller.abort(), 5);
    await expect(pending).rejects.toMatchObject({ kind: 'aborted' });
    expect(calls).toHaveLength(1);
  });
});

describe('retries', () => {
  it('retries once after a network error, then succeeds', async () => {
    const { client, calls } = fakeClient(new TypeError('fetch failed'), ok('x'));
    await expect(createTransport(client, fast).generate(request)).resolves.toMatchObject({ text: 'x' });
    expect(calls).toHaveLength(2);
  });

  it('retries a 5xx only once', async () => {
    const unavailable = () => new ApiError({ message: '{"error":{"code":503,"status":"UNAVAILABLE"}}', status: 503 });
    const { client, calls } = fakeClient(unavailable(), unavailable(), ok('x'));
    await expect(createTransport(client, fast).generate(request)).rejects.toMatchObject({ kind: 'network' });
    expect(calls).toHaveLength(2);
  });

  it('retries a rate limit once', async () => {
    const limited = () =>
      new ApiError({ message: '{"error":{"code":429,"status":"RESOURCE_EXHAUSTED","message":"slow down"}}', status: 429 });
    const first = fakeClient(limited(), ok('x'));
    await expect(createTransport(first.client, fast).generate(request)).resolves.toMatchObject({ text: 'x' });
    expect(first.calls).toHaveLength(2);
    const second = fakeClient(limited(), limited(), ok('x'));
    await expect(createTransport(second.client, fast).generate(request)).rejects.toMatchObject({ kind: 'rate-limit' });
    expect(second.calls).toHaveLength(2);
  });

  it('does not retry a bad key, a quota error, a blocked answer or a bad response', async () => {
    const answers: Array<SdkResponseLike | Error> = [
      new ApiError({ message: '{"error":{"code":403,"status":"PERMISSION_DENIED"}}', status: 403 }),
      new ApiError({ message: '{"error":{"code":402,"status":"RESOURCE_EXHAUSTED"}}', status: 402 }),
      { text: undefined, candidates: [{ finishReason: 'SAFETY' }] },
      { text: undefined },
    ];
    for (const answer of answers) {
      const { client, calls } = fakeClient(answer, ok('x'));
      await expect(createTransport(client, fast).generate(request)).rejects.toBeInstanceOf(GeminiError);
      expect(calls).toHaveLength(1);
    }
  });
});
