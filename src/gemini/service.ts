import type {
  CallOptions,
  GeminiService,
  GeminiTransport,
  GenerateRequest,
  GlossItem,
  ImageInput,
  LanguageConfig,
  ModelConfig,
  ModelRole,
  ReadResult,
  ReplyOptions,
  Speaker,
  ThreadMessage,
  UtteranceTranslation,
} from '../contracts';
import { GeminiError } from '../contracts';
import { HOME_LANGUAGE } from '../config/languages';
import { bytesToBase64 } from './encoding';
import { MODELS } from './models';
import * as prompts from './prompts';
import * as schemas from './schemas';
import { asArray, asEnum, asObject, asOptionalString, asString, badResponse, parseJson } from './validate';

/**
 * The GeminiService: every method is one structured-output call through the transport,
 * with the answer validated by hand. Prompts live in ./prompts, schemas in ./schemas.
 */

/** Output caps: generous enough for long threads, low enough to stop a runaway answer. */
const MAX_TOKENS = {
  read: 16_384,
  short: 2_048,
  gloss: 4_096,
} as const;

const normalise = (text: string): string => text.normalize('NFKC').replace(/\s+/g, ' ').trim();

export function createGeminiService(transport: GeminiTransport, models: ModelConfig = MODELS): GeminiService {
  const home: LanguageConfig = HOME_LANGUAGE;
  const request = (
    role: Exclude<ModelRole, 'judge'>,
    body: Omit<GenerateRequest, 'model' | 'thinking'>,
  ): GenerateRequest => {
    const thinking = models.thinking[role];
    return { model: models[role], ...body, ...(thinking ? { thinking } : {}) };
  };

  const call = async (generate: GenerateRequest, signal?: AbortSignal): Promise<Record<string, unknown>> => {
    const response = await transport.generate(generate, signal);
    return asObject(parseJson(response.text), 'the response');
  };

  const readMessages = (
    value: unknown,
    sideField: 'speaker' | 'side',
    sides: readonly Speaker[],
  ): ReadResult => {
    const root = asObject(value, 'the response');
    const messages: ThreadMessage[] = [];
    asArray(root.messages, 'messages').forEach((item, index) => {
      const entry = asObject(item, `messages[${index}]`);
      const speaker = asEnum(entry[sideField], sides, `messages[${index}].${sideField}`);
      const original = asString(entry.original, `messages[${index}].original`);
      const english = asString(entry.english, `messages[${index}].english`);
      const note = asOptionalString(entry.note, `messages[${index}].note`);
      if (original === '' && english === '') return;
      messages.push({ speaker, original, english, ...(note ? { note } : {}) });
    });
    return { gist: asString(root.gist, 'gist'), messages };
  };

  const reply = async (english: string, options: ReplyOptions): Promise<string> => {
    const thread = options.thread?.length ? options.thread : undefined;
    const parts = [{ text: prompts.writeReplyPrompt(english) }];
    if (thread) parts.unshift({ text: prompts.threadContext(thread) });
    const result = await call(
      request('text', {
        system: prompts.writeReplySystem(home, options.partner, options.register, !!thread),
        parts,
        responseSchema: schemas.WRITE_REPLY_SCHEMA,
        maxOutputTokens: MAX_TOKENS.short,
      }),
      options.signal,
    );
    const text = asString(result.reply, 'reply');
    if (text === '') throw badResponse('reply is empty');
    return text;
  };

  return {
    async testKey(signal) {
      // The cheapest call there is: a few input tokens and at most 16 output tokens on the text model.
      // An empty or cut-off answer still proves that the key was accepted.
      try {
        await transport.generate(
          request('text', { parts: [{ text: prompts.TEST_KEY_PROMPT }], maxOutputTokens: 16 }),
          signal,
        );
      } catch (error) {
        if (error instanceof GeminiError && error.kind === 'bad-response') return;
        throw error;
      }
    },

    async readText(text, options) {
      if (text.trim() === '') return { gist: '', messages: [] };
      const result = await call(
        request('text', {
          system: prompts.readTextSystem(home, options.partner),
          parts: [{ text: prompts.readTextPrompt(text) }],
          responseSchema: schemas.READ_TEXT_SCHEMA,
          maxOutputTokens: MAX_TOKENS.read,
        }),
        options.signal,
      );
      return readMessages(result, 'speaker', ['them', 'me', 'unknown']);
    },

    async readScreenshots(images: ImageInput[], options: CallOptions) {
      if (images.length === 0) return { gist: '', messages: [] };
      const parts: GenerateRequest['parts'] = [];
      images.forEach((image, index) => {
        parts.push({ text: `Screenshot ${index + 1} of ${images.length}:` });
        parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
      });
      parts.push({ text: prompts.readScreenshotsPrompt(images.length) });
      const result = await call(
        request('vision', {
          system: prompts.readScreenshotsSystem(home, options.partner),
          parts,
          responseSchema: schemas.READ_SCREENSHOTS_SCHEMA,
          maxOutputTokens: MAX_TOKENS.read,
        }),
        options.signal,
      );
      return readMessages(result, 'side', ['them', 'me']);
    },

    async writeReply(english, options) {
      if (english.trim() === '') return '';
      return reply(english, options);
    },

    async replyAlternatives(english, current, options) {
      if (english.trim() === '') return [];
      const thread = options.thread?.length ? options.thread : undefined;
      const parts = [{ text: prompts.replyAlternativesPrompt(english, current) }];
      if (thread) parts.unshift({ text: prompts.threadContext(thread) });
      const result = await call(
        request('text', {
          system: prompts.replyAlternativesSystem(home, options.partner, options.register, !!thread),
          parts,
          responseSchema: schemas.REPLY_ALTERNATIVES_SCHEMA,
          maxOutputTokens: MAX_TOKENS.short,
        }),
        options.signal,
      );
      const seen = new Set([normalise(current)]);
      const alternatives: string[] = [];
      asArray(result.alternatives, 'alternatives').forEach((item, index) => {
        const text = asString(item, `alternatives[${index}]`);
        const key = normalise(text);
        if (text === '' || seen.has(key)) return;
        seen.add(key);
        alternatives.push(text);
      });
      if (alternatives.length < 2) {
        throw badResponse('fewer than two alternatives that differ from the current version and from each other');
      }
      return alternatives.slice(0, 2);
    },

    async backTranslate(partnerText, options) {
      // Only the partner-language text and the language configs go into this request:
      // nothing from the English input or the thread, so the result is an independent check.
      if (partnerText.trim() === '') return '';
      const result = await call(
        request('text', {
          system: prompts.backTranslateSystem(home, options.partner),
          parts: [{ text: prompts.backTranslatePrompt(partnerText) }],
          responseSchema: schemas.BACK_TRANSLATE_SCHEMA,
          maxOutputTokens: MAX_TOKENS.short,
        }),
        options.signal,
      );
      return asString(result.english, 'english');
    },

    async reading(partnerText, options) {
      const system = options.partner.reading;
      if (!system || partnerText.trim() === '') return '';
      const result = await call(
        request('text', {
          system: prompts.readingSystem(options.partner, system),
          parts: [{ text: prompts.readingPrompt(partnerText) }],
          responseSchema: schemas.READING_SCHEMA,
          maxOutputTokens: MAX_TOKENS.short,
        }),
        options.signal,
      );
      return asString(result.reading, 'reading');
    },

    async explain(partnerText, options) {
      if (partnerText.trim() === '') return [];
      const result = await call(
        request('text', {
          system: prompts.explainSystem(home, options.partner),
          parts: [{ text: prompts.explainPrompt(partnerText) }],
          responseSchema: schemas.explainSchema(options.partner),
          maxOutputTokens: MAX_TOKENS.gloss,
        }),
        options.signal,
      );
      const items: GlossItem[] = [];
      asArray(result.items, 'items').forEach((value, index) => {
        const entry = asObject(value, `items[${index}]`);
        const surface = asString(entry.surface, `items[${index}].surface`);
        const meaning = asString(entry.meaning, `items[${index}].meaning`);
        const reading = options.partner.reading ? asOptionalString(entry.reading, `items[${index}].reading`) : undefined;
        const note = asOptionalString(entry.note, `items[${index}].note`);
        if (surface === '') return;
        items.push({ surface, ...(reading ? { reading } : {}), meaning, ...(note ? { note } : {}) });
      });
      return items;
    },

    async translateUtterance(wav, options): Promise<UtteranceTranslation> {
      const silent: UtteranceTranslation = { isSpeech: false, detectedLanguage: 'other', transcript: '', translation: '' };
      if (wav.byteLength === 0) return silent;
      const withReading = !!options.withReading && options.partner.reading !== null;
      const result = await call(
        request('audio', {
          system: prompts.utteranceSystem(home, options.partner, options.direction, withReading),
          parts: [
            { inlineData: { mimeType: 'audio/wav', data: bytesToBase64(wav) } },
            { text: prompts.UTTERANCE_PROMPT },
          ],
          responseSchema: schemas.utteranceSchema(home, options.partner, withReading),
          maxOutputTokens: MAX_TOKENS.short,
        }),
        options.signal,
      );
      const detected = asEnum(
        result.detectedLanguage,
        schemas.utteranceLanguages(home, options.partner),
        'detectedLanguage',
      );
      const transcript = asString(result.transcript, 'transcript');
      const translation = asString(result.translation, 'translation');
      if (detected === 'none' || transcript === '') return silent;
      const reading = withReading && detected !== 'other' ? asOptionalString(result.reading, 'reading') : undefined;
      return {
        isSpeech: true,
        detectedLanguage: detected,
        transcript,
        translation,
        ...(reading ? { reading } : {}),
      };
    },
  };
}
