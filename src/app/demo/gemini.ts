import type {
  CallOptions,
  Direction,
  GeminiService,
  GlossItem,
  ImageInput,
  ReadResult,
  ReplyOptions,
  UtteranceTranslation,
} from '../../contracts';
import { GeminiError } from '../../contracts';
import { HOME_LANGUAGE } from '../../config/languages';
import { demoContent } from './content';

export interface DemoTiming {
  /** Milliseconds before a fake call resolves. Default: 300 to 600. */
  latency: () => number;
}

export const defaultLatency = (): number => 300 + Math.floor(Math.random() * 300);

/** Resolves with a fresh copy of `value()` after the latency, or rejects with `aborted`. */
function respond<T>(timing: DemoTiming, value: () => T, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const aborted = () => new GeminiError('aborted', 'Cancelled.');
    if (signal?.aborted) {
      reject(aborted());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(aborted());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      try {
        resolve(structuredClone(value()));
      } catch (error) {
        reject(error instanceof GeminiError ? error : new GeminiError('unknown', String(error)));
      }
    }, timing.latency());
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** A fake `GeminiService`: believable canned answers, no network. */
export function createDemoGemini(timing: DemoTiming = { latency: defaultLatency }): GeminiService {
  let utteranceTurn = 0;

  const readingOf = (text: string, options: CallOptions): string => {
    if (!options.partner.reading) return '';
    const content = demoContent(options.partner.code);
    return content.readings[text.trim()] ?? content.fallbackReading;
  };

  return {
    testKey(signal?: AbortSignal) {
      return respond(timing, () => undefined, signal);
    },

    readText(_text: string, options: CallOptions): Promise<ReadResult> {
      return respond(timing, () => demoContent(options.partner.code).read, options.signal);
    },

    readScreenshots(_images: ImageInput[], options: CallOptions): Promise<ReadResult> {
      return respond(timing, () => demoContent(options.partner.code).read, options.signal);
    },

    writeReply(_english: string, options: ReplyOptions): Promise<string> {
      return respond(timing, () => demoContent(options.partner.code).reply.byRegister[options.register], options.signal);
    },

    replyAlternatives(_english: string, current: string, options: ReplyOptions): Promise<string[]> {
      return respond(
        timing,
        () => {
          const { reply } = demoContent(options.partner.code);
          const pool = [...reply.alternatives, ...Object.values(reply.byRegister)].filter((text) => text !== current);
          return pool.slice(0, 2);
        },
        options.signal,
      );
    },

    backTranslate(_partnerText: string, options: CallOptions): Promise<string> {
      return respond(timing, () => demoContent(options.partner.code).reply.backTranslation, options.signal);
    },

    reading(partnerText: string, options: CallOptions): Promise<string> {
      return respond(timing, () => readingOf(partnerText, options), options.signal);
    },

    explain(_partnerText: string, options: CallOptions): Promise<GlossItem[]> {
      return respond(timing, () => demoContent(options.partner.code).explain.items, options.signal);
    },

    translateUtterance(
      _wav: Uint8Array,
      options: CallOptions & { direction: Direction; withReading?: boolean },
    ): Promise<UtteranceTranslation> {
      return respond(
        timing,
        () => {
          const { dialogue } = demoContent(options.partner.code);
          const speaker =
            options.direction === 'to-home'
              ? 'partner'
              : options.direction === 'to-partner'
                ? 'home'
                : utteranceTurn++ % 2 === 0
                  ? 'home'
                  : 'partner';
          const line = dialogue.find((candidate) => candidate.speaker === speaker) ?? dialogue[0];
          if (!line) return { isSpeech: false, detectedLanguage: 'other', transcript: '', translation: '' };
          const fromPartner = speaker === 'partner';
          const result: UtteranceTranslation = {
            isSpeech: true,
            detectedLanguage: fromPartner ? options.partner.code : HOME_LANGUAGE.code,
            transcript: fromPartner ? line.partner : line.home,
            translation: fromPartner ? line.home : line.partner,
          };
          if (options.withReading) {
            const reading = readingOf(line.partner, options);
            if (reading) result.reading = reading;
          }
          return result;
        },
        options.signal,
      );
    },
  };
}
