import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { GeminiTransport, GenerateRequest, LanguageConfig, ThreadMessage } from '../../../src/contracts';
import { GeminiError } from '../../../src/contracts';
import { HOME_LANGUAGE, PARTNER_LANGUAGES } from '../../../src/config/languages';
import { MODELS, createGeminiService } from '../../../src/gemini';
import { base64ToBytes, bytesToBase64 } from '../../../src/gemini/encoding';

/** Request shaping and response validation for every service method, on a fake transport. */

const PARTNER = PARTNER_LANGUAGES[0]!;
const OTHER = PARTNER_LANGUAGES[1]!;
const NO_READING: LanguageConfig = { ...PARTNER, code: 'xx', name: 'Latinish', reading: null };

function fakeTransport(...answers: Array<string | Error>) {
  const requests: GenerateRequest[] = [];
  const signals: Array<AbortSignal | undefined> = [];
  const transport: GeminiTransport = {
    async generate(request, signal) {
      requests.push(request);
      signals.push(signal);
      const next = answers.shift();
      if (next === undefined) throw new Error('no more fake answers');
      if (next instanceof Error) throw next;
      return { text: next };
    },
  };
  return { transport, requests, signals, service: createGeminiService(transport, MODELS) };
}

const json = (value: unknown) => JSON.stringify(value);
const textOf = (request: GenerateRequest | undefined): string =>
  (request?.parts ?? []).map((part) => ('text' in part ? part.text : `[${part.inlineData.mimeType}]`)).join('\n');

const READ_ANSWER = json({
  messages: [
    { speaker: 'them', original: 'A', intent: 'asks', english: 'a', note: null },
    { speaker: 'me', original: 'B', intent: 'agrees', english: 'b', note: 'tone' },
  ],
  gist: 'They agree.',
});

describe('readText', () => {
  it('uses the text model with a schema, the language names and the chat labels', async () => {
    const { requests, service, signals } = fakeTransport(READ_ANSWER);
    const controller = new AbortController();
    await service.readText('[18:02] label: hello', { partner: PARTNER, signal: controller.signal });
    const request = requests[0]!;
    expect(request.model).toBe(MODELS.text);
    expect(request.thinking).toEqual(MODELS.thinking.text);
    expect(request.responseSchema).toMatchObject({ required: ['messages', 'gist'] });
    expect(request.system).toContain(PARTNER.name);
    expect(request.system).toContain(HOME_LANGUAGE.name);
    for (const label of [...PARTNER.chatLabels!.them, ...PARTNER.chatLabels!.me]) expect(request.system).toContain(label);
    expect(textOf(request)).toContain('[18:02] label: hello');
    expect(signals[0]).toBe(controller.signal);
  });

  it('returns the messages in order, drops the working field, and turns a null note into no note', async () => {
    const { service } = fakeTransport(READ_ANSWER);
    const result = await service.readText('x', { partner: PARTNER });
    expect(result).toEqual({
      gist: 'They agree.',
      messages: [
        { speaker: 'them', original: 'A', english: 'a' },
        { speaker: 'me', original: 'B', english: 'b', note: 'tone' },
      ],
    });
    expect('note' in result.messages[0]!).toBe(false);
  });

  it('makes no call for empty text', async () => {
    const { requests, service } = fakeTransport();
    await expect(service.readText('  \n', { partner: PARTNER })).resolves.toEqual({ gist: '', messages: [] });
    expect(requests).toHaveLength(0);
  });

  it.each([
    ['not JSON', 'Sure! Here you go'],
    ['no messages array', json({ gist: 'g' })],
    ['a bad speaker', json({ gist: 'g', messages: [{ speaker: 'boss', original: 'a', english: 'a', note: null }] })],
    ['a missing original', json({ gist: 'g', messages: [{ speaker: 'me', english: 'a', note: null }] })],
    ['a note that is a number', json({ gist: 'g', messages: [{ speaker: 'me', original: 'a', english: 'a', note: 3 }] })],
    ['no gist', json({ messages: [] })],
    ['an array at the top', json([])],
  ])('throws bad-response for %s', async (_label, answer) => {
    const { service } = fakeTransport(answer);
    await expect(service.readText('x', { partner: PARTNER })).rejects.toMatchObject({ kind: 'bad-response' });
  });

  it('accepts JSON wrapped in a Markdown fence', async () => {
    const { service } = fakeTransport('```json\n' + READ_ANSWER + '\n```');
    await expect(service.readText('x', { partner: PARTNER })).resolves.toMatchObject({ gist: 'They agree.' });
  });

  it('passes transport errors through', async () => {
    const { service } = fakeTransport(new GeminiError('bad-key', 'rejected'));
    await expect(service.readText('x', { partner: PARTNER })).rejects.toMatchObject({ kind: 'bad-key' });
  });
});

describe('readScreenshots', () => {
  it('uses the vision model and sends the images in order, each labelled', async () => {
    const answer = json({
      messages: [{ side: 'them', original: 'A', intent: 'i', english: 'a', note: null }],
      gist: 'g',
    });
    const { requests, service } = fakeTransport(answer);
    const result = await service.readScreenshots(
      [
        { mimeType: 'image/png', data: 'FIRST' },
        { mimeType: 'image/jpeg', data: 'SECOND' },
      ],
      { partner: PARTNER },
    );
    const request = requests[0]!;
    expect(request.model).toBe(MODELS.vision);
    expect(request.thinking).toEqual(MODELS.thinking.vision);
    expect(request.responseSchema).toBeDefined();
    const images = request.parts.flatMap((part) => ('inlineData' in part ? [part.inlineData] : []));
    expect(images).toEqual([
      { mimeType: 'image/png', data: 'FIRST' },
      { mimeType: 'image/jpeg', data: 'SECOND' },
    ]);
    const first = request.parts.findIndex((part) => 'text' in part && part.text.startsWith('Screenshot 1 of 2'));
    const second = request.parts.findIndex((part) => 'text' in part && part.text.startsWith('Screenshot 2 of 2'));
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThan(first);
    expect(request.system).toMatch(/left/i);
    expect(request.system).toMatch(/right/i);
    expect(result.messages).toEqual([{ speaker: 'them', original: 'A', english: 'a' }]);
  });

  it('rejects a side other than them or me', async () => {
    const answer = json({ messages: [{ side: 'unknown', original: 'A', english: 'a', note: null }], gist: 'g' });
    const { service } = fakeTransport(answer);
    await expect(
      service.readScreenshots([{ mimeType: 'image/png', data: 'X' }], { partner: PARTNER }),
    ).rejects.toMatchObject({ kind: 'bad-response' });
  });
});

const THREAD: ThreadMessage[] = [
  { speaker: 'them', original: 'THREAD-ORIGINAL-ONE', english: 'thread english one' },
  { speaker: 'me', original: 'THREAD-ORIGINAL-TWO', english: 'thread english two' },
];

describe('writeReply', () => {
  it.each(['casual', 'polite', 'formal'] as const)(
    'puts the %s register definition, and only that one, in the system text',
    async (register) => {
      const { requests, service } = fakeTransport(json({ reply: ' REPLY ' }));
      await expect(service.writeReply('See you at 7:15', { partner: PARTNER, register })).resolves.toBe('REPLY');
      const request = requests[0]!;
      expect(request.model).toBe(MODELS.text);
      expect(request.responseSchema).toBeDefined();
      expect(request.system).toContain(PARTNER.registers[register]);
      for (const other of (['casual', 'polite', 'formal'] as const).filter((r) => r !== register)) {
        expect(request.system).not.toContain(PARTNER.registers[other]);
      }
      expect(textOf(request)).toContain('See you at 7:15');
      expect(request.system).not.toMatch(/<thread>/);
    },
  );

  it('sends the thread as context in its own part, not in the system text', async () => {
    const { requests, service } = fakeTransport(json({ reply: 'R' }));
    await service.writeReply('Yes', { partner: PARTNER, register: 'polite', thread: THREAD });
    const request = requests[0]!;
    expect(textOf(request)).toContain('THREAD-ORIGINAL-ONE');
    expect(textOf(request)).toContain('THREAD-ORIGINAL-TWO');
    expect(request.system).not.toContain('THREAD-ORIGINAL-ONE');
    expect(request.system).toMatch(/context only/);
  });

  it('throws bad-response for an empty reply', async () => {
    const { service } = fakeTransport(json({ reply: '  ' }));
    await expect(service.writeReply('Hi', { partner: PARTNER, register: 'polite' })).rejects.toMatchObject({
      kind: 'bad-response',
    });
  });
});

describe('replyAlternatives', () => {
  it('asks for exactly two and returns two', async () => {
    const { requests, service } = fakeTransport(json({ alternatives: ['ALT-1', 'ALT-2'] }));
    const result = await service.replyAlternatives('Hi', 'CURRENT', { partner: PARTNER, register: 'formal' });
    expect(result).toEqual(['ALT-1', 'ALT-2']);
    const request = requests[0]!;
    expect(request.responseSchema).toMatchObject({
      properties: { alternatives: { minItems: 2, maxItems: 2 } },
    });
    expect(request.system).toContain(PARTNER.registers.formal);
    expect(textOf(request)).toContain('CURRENT');
  });

  it('throws bad-response when an alternative repeats the current version or the other one', async () => {
    for (const alternatives of [
      ['CURRENT', 'ALT'],
      ['ALT', ' ALT '],
      ['ALT'],
    ]) {
      const { service } = fakeTransport(json({ alternatives }));
      await expect(
        service.replyAlternatives('Hi', 'CURRENT', { partner: PARTNER, register: 'polite' }),
      ).rejects.toMatchObject({ kind: 'bad-response' });
    }
  });
});

describe('backTranslate', () => {
  it('sends only the partner-language text: no trace of the English input or the thread', async () => {
    const english = 'UNIQUE ENGLISH INPUT about the 3,500 yen tickets';
    const { requests, service } = fakeTransport(json({ reply: 'PARTNER-TEXT' }), json({ english: 'back' }));
    const reply = await service.writeReply(english, { partner: PARTNER, register: 'polite', thread: THREAD });
    await expect(service.backTranslate(reply, { partner: PARTNER })).resolves.toBe('back');
    const request = requests[1]!;
    const everything = JSON.stringify(request);
    expect(everything).toContain('PARTNER-TEXT');
    expect(everything).not.toContain('UNIQUE ENGLISH INPUT');
    expect(everything).not.toContain('3,500 yen');
    expect(everything).not.toContain('THREAD-ORIGINAL');
    expect(everything).not.toContain('thread english');
    for (const definition of Object.values(PARTNER.registers)) expect(everything).not.toContain(definition);
    expect(request.model).toBe(MODELS.text);
    expect(request.responseSchema).toBeDefined();
  });

  it('builds the same system text for any input', async () => {
    const { requests, service } = fakeTransport(json({ english: 'a' }), json({ english: 'b' }));
    await service.backTranslate('first', { partner: PARTNER });
    await service.backTranslate('second', { partner: PARTNER });
    expect(requests[0]!.system).toBe(requests[1]!.system);
  });
});

describe('reading', () => {
  it('makes no call and resolves empty when the language has no reading system', async () => {
    const { requests, service } = fakeTransport();
    await expect(service.reading('hello', { partner: NO_READING })).resolves.toBe('');
    expect(requests).toHaveLength(0);
  });

  it('uses the reading instruction of the language', async () => {
    const { requests, service } = fakeTransport(json({ reading: 'konnichiwa' }));
    await expect(service.reading('TEXT', { partner: PARTNER })).resolves.toBe('konnichiwa');
    expect(requests[0]!.system).toContain(PARTNER.reading!.instruction);
    expect(requests[0]!.model).toBe(MODELS.text);
  });
});

describe('explain', () => {
  it('returns the gloss in order, with null readings and notes absent', async () => {
    const answer = json({
      items: [
        { surface: 'W1', reading: 'r1', meaning: 'm1', note: null },
        { surface: 'W2', reading: '', meaning: 'm2', note: 'n2' },
      ],
    });
    const { requests, service } = fakeTransport(answer);
    await expect(service.explain('W1W2', { partner: PARTNER })).resolves.toEqual([
      { surface: 'W1', reading: 'r1', meaning: 'm1' },
      { surface: 'W2', meaning: 'm2', note: 'n2' },
    ]);
    expect(requests[0]!.responseSchema).toMatchObject({
      properties: { items: { items: { required: ['surface', 'reading', 'meaning', 'note'] } } },
    });
  });

  it('asks for no reading when the language has none', async () => {
    const { requests, service } = fakeTransport(json({ items: [{ surface: 'a', reading: 'x', meaning: 'b', note: null }] }));
    await expect(service.explain('a', { partner: NO_READING })).resolves.toEqual([{ surface: 'a', meaning: 'b' }]);
    expect(JSON.stringify(requests[0]!.responseSchema)).not.toContain('reading');
  });

  it('throws bad-response for an item without a meaning', async () => {
    const { service } = fakeTransport(json({ items: [{ surface: 'a', note: null }] }));
    await expect(service.explain('a', { partner: PARTNER })).rejects.toMatchObject({ kind: 'bad-response' });
  });
});

describe('translateUtterance', () => {
  const wav = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 250, 251, 252]);

  it('sends the WAV inline as audio/wav on the audio model', async () => {
    const { requests, service } = fakeTransport(
      json({ detectedLanguage: PARTNER.code, transcript: 'T', translation: 'E' }),
    );
    const result = await service.translateUtterance(wav, { partner: PARTNER, direction: 'auto' });
    const request = requests[0]!;
    expect(request.model).toBe(MODELS.audio);
    expect(request.thinking).toEqual(MODELS.thinking.audio);
    const audio = request.parts.find((part) => 'inlineData' in part);
    expect(audio).toEqual({ inlineData: { mimeType: 'audio/wav', data: bytesToBase64(wav) } });
    expect(request.responseSchema).toMatchObject({
      properties: { detectedLanguage: { enum: [HOME_LANGUAGE.code, PARTNER.code, 'other', 'none'] } },
    });
    expect(JSON.stringify(request.responseSchema)).not.toContain('reading');
    expect(result).toEqual({ isSpeech: true, detectedLanguage: PARTNER.code, transcript: 'T', translation: 'E' });
  });

  it.each([
    ['to-partner', HOME_LANGUAGE.name],
    ['to-home', PARTNER.name],
  ] as const)('tells the model the language for direction %s', async (direction, spoken) => {
    const { requests, service } = fakeTransport(json({ detectedLanguage: 'other', transcript: 'x', translation: 'y' }));
    await service.translateUtterance(wav, { partner: PARTNER, direction });
    expect(requests[0]!.system).toContain(`speaking ${spoken}`);
  });

  it('returns no speech, with empty strings, when the model says none', async () => {
    const { service } = fakeTransport(json({ detectedLanguage: 'none', transcript: '', translation: '' }));
    await expect(service.translateUtterance(wav, { partner: PARTNER, direction: 'auto' })).resolves.toEqual({
      isSpeech: false,
      detectedLanguage: 'other',
      transcript: '',
      translation: '',
    });
  });

  it('asks for and returns a reading only when requested and the language has one', async () => {
    const withReading = fakeTransport(
      json({ detectedLanguage: HOME_LANGUAGE.code, transcript: 'hi', translation: 'P', reading: 'ROMAN' }),
    );
    await expect(
      withReading.service.translateUtterance(wav, { partner: PARTNER, direction: 'auto', withReading: true }),
    ).resolves.toMatchObject({ reading: 'ROMAN' });
    expect(withReading.requests[0]!.responseSchema).toMatchObject({ required: expect.arrayContaining(['reading']) });
    expect(withReading.requests[0]!.system).toContain(PARTNER.reading!.instruction);

    const noSystem = fakeTransport(json({ detectedLanguage: 'en', transcript: 'hi', translation: 'P', reading: 'ROMAN' }));
    const result = await noSystem.service.translateUtterance(wav, {
      partner: NO_READING,
      direction: 'auto',
      withReading: true,
    });
    expect(result.reading).toBeUndefined();
    expect(JSON.stringify(noSystem.requests[0]!.responseSchema)).not.toContain('reading');
  });

  it('throws bad-response for a language outside the enum', async () => {
    const { service } = fakeTransport(json({ detectedLanguage: 'fr', transcript: 'x', translation: 'y' }));
    await expect(service.translateUtterance(wav, { partner: PARTNER, direction: 'auto' })).rejects.toMatchObject({
      kind: 'bad-response',
    });
  });
});

describe('testKey', () => {
  it('makes one small call on the text model without a schema', async () => {
    const { requests, service } = fakeTransport('OK');
    await service.testKey();
    expect(requests).toHaveLength(1);
    expect(requests[0]!.model).toBe(MODELS.text);
    expect(requests[0]!.responseSchema).toBeUndefined();
    expect(requests[0]!.maxOutputTokens).toBeLessThanOrEqual(16);
  });

  it('treats an empty answer as a working key, and passes real errors through', async () => {
    const empty = fakeTransport(new GeminiError('bad-response', 'no text'));
    await expect(empty.service.testKey()).resolves.toBeUndefined();
    const rejected = fakeTransport(new GeminiError('bad-key', 'no'));
    await expect(rejected.service.testKey()).rejects.toMatchObject({ kind: 'bad-key' });
  });
});

describe('languages are configuration', () => {
  it('builds every prompt from the language config', async () => {
    const answers = [
      READ_ANSWER,
      json({ messages: [], gist: 'g' }),
      json({ reply: 'r' }),
      json({ alternatives: ['a', 'b'] }),
      json({ english: 'e' }),
      json({ reading: 'r' }),
      json({ items: [] }),
      json({ detectedLanguage: 'none', transcript: '', translation: '' }),
    ];
    const { requests, service } = fakeTransport(...answers);
    const options = { partner: OTHER };
    await service.readText('x', options);
    await service.readScreenshots([{ mimeType: 'image/png', data: 'X' }], options);
    await service.writeReply('x', { ...options, register: 'casual' });
    await service.replyAlternatives('x', 'c', { ...options, register: 'casual' });
    await service.backTranslate('x', options);
    await service.reading('x', options);
    await service.explain('x', options);
    await service.translateUtterance(new Uint8Array([1]), { ...options, direction: 'auto' });
    expect(requests).toHaveLength(8);
    for (const request of requests) {
      expect(request.system).toContain(OTHER.name);
      expect(request.system).not.toContain(PARTNER.name);
    }
  });

  it('no source file in src/gemini names a specific partner language', () => {
    const dir = resolve(import.meta.dirname, '../../../src/gemini');
    for (const file of readdirSync(dir)) {
      const source = readFileSync(resolve(dir, file), 'utf8');
      for (const language of PARTNER_LANGUAGES) {
        expect(source, file).not.toContain(language.name);
        expect(source, file).not.toContain(language.nativeName);
      }
      expect(source, file).not.toMatch(/romaji|hiragana|katakana|kanji|hangul/i);
    }
  });
});

describe('encoding', () => {
  it('matches Node base64 for small and large inputs', () => {
    for (const size of [0, 1, 2, 3, 100, 70_000]) {
      const bytes = new Uint8Array(size).map((_, i) => (i * 37 + 11) % 256);
      const encoded = bytesToBase64(bytes);
      expect(encoded).toBe(Buffer.from(bytes).toString('base64'));
      expect(Array.from(base64ToBytes(encoded))).toEqual(Array.from(bytes));
    }
  });
});
