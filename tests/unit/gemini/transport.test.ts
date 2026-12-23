import type { GenerateContentParameters } from '@google/genai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GenerateRequest } from '../../../src/contracts';
import { GeminiError } from '../../../src/contracts';
import { createTransport, deadlineFor, type SdkClientLike, type SdkResponseLike } from '../../../src/gemini/transport';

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
  vi.useRealTimers();
});

/** A client whose call never settles, like a fetch stalled on a weak network. Records the signal it got. */
function stalledClient() {
  const signals: Array<AbortSignal | undefined> = [];
  const client: SdkClientLike = {
    models: {
      generateContent(params) {
        signals.push(params.config?.abortSignal);
        return new Promise<SdkResponseLike>(() => {});
      },
    },
  };
  return { client, signals };
}

const image = (data: string) => ({ inlineData: { mimeType: 'image/png', data } });
const textOnly: GenerateRequest = { model: 'm', parts: [{ text: 'x' }] };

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
    const { abortSignal, ...config } = params.config ?? {};
    expect(config).toEqual({
      systemInstruction: 'system text',
      responseMimeType: 'application/json',
      responseJsonSchema: request.responseSchema,
      temperature: 0.2,
      thinkingConfig: { thinkingLevel: 'MINIMAL' },
      maxOutputTokens: 64,
    });
    // The SDK gets the transport's own per-attempt signal, which carries the deadline.
    expect(abortSignal).toBeInstanceOf(AbortSignal);
    expect(abortSignal?.aborted).toBe(false);
  });

  it('sends no JSON settings when there is no schema', async () => {
    const { client, calls } = fakeClient(ok('plain'));
    await createTransport(client, fast).generate({ model: 'm', parts: [{ text: 'x' }] });
    const { abortSignal, ...config } = calls[0]!.config ?? {};
    expect(config).toEqual({});
    expect(abortSignal).toBeInstanceOf(AbortSignal);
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

describe('deadline', () => {
  it('rejects a call that never settles as network after 45 s, and aborts the call', async () => {
    vi.useFakeTimers();
    const { client, signals } = stalledClient();
    const outcome = createTransport(client, fast)
      .generate(textOnly)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(44_999);
    expect(signals[0]?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = (await outcome) as GeminiError;
    expect(error).toBeInstanceOf(GeminiError);
    expect(error.kind).toBe('network');
    expect(error.message).toMatch(/timed out/);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('does not retry after a timeout', async () => {
    vi.useFakeTimers();
    const { client, signals } = stalledClient();
    const outcome = createTransport(client, { networkRetryMs: 0 })
      .generate(textOnly)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(45_000);
    await expect(outcome).resolves.toMatchObject({ kind: 'network' });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(signals).toHaveLength(1);
  });

  it("still maps the caller's abort to aborted, before the deadline", async () => {
    vi.useFakeTimers();
    const { client, signals } = stalledClient();
    const controller = new AbortController();
    const outcome = createTransport(client, fast)
      .generate(textOnly, controller.signal)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(10_000);
    controller.abort();
    await expect(outcome).resolves.toMatchObject({ kind: 'aborted' });
    expect(signals[0]?.aborted).toBe(true);
  });

  it('gives a request with images 15 s more per image', async () => {
    vi.useFakeTimers();
    const { client } = stalledClient();
    let settled = false;
    const outcome = createTransport(client, fast)
      .generate({ model: 'm', parts: [{ text: 'a' }, image('1'), { text: 'b' }, image('2')] })
      .catch((error: unknown) => error)
      .finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(74_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(outcome).resolves.toMatchObject({ kind: 'network' });
  });

  it('computes the deadline from the image parts, within the 120 s cap', () => {
    expect(deadlineFor(textOnly)).toBe(45_000);
    expect(deadlineFor({ model: 'm', parts: [{ inlineData: { mimeType: 'audio/wav', data: 'A' } }] })).toBe(45_000);
    expect(deadlineFor({ model: 'm', parts: [image('1')] })).toBe(60_000);
    expect(deadlineFor({ model: 'm', parts: Array.from({ length: 10 }, (_, i) => image(String(i))) })).toBe(120_000);
  });

  it('clears its timer when the call answers in time', async () => {
    vi.useFakeTimers();
    const { client } = fakeClient(ok('x'));
    await expect(createTransport(client, fast).generate(textOnly)).resolves.toMatchObject({ text: 'x' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('createSdkTransport takes the deadline as a third option', async () => {
    vi.useFakeTimers();
    constructed.generate.mockImplementation(() => new Promise(() => {}));
    const outcome = createSdkTransport(PLAIN_SECRET, MODELS, { timeoutMs: 1_000 })
      .generate(textOnly)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(outcome).resolves.toMatchObject({ kind: 'network', message: expect.stringMatching(/timed out/) });
  });
});
