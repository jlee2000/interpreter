/**
 * The Live translation wire protocol, exactly as recorded in docs/gemini-notes.md
 * sections 1.2 to 1.6 (raw WebSocket route: translationConfig sits inside generationConfig).
 */
import type { LanguageCode } from '../contracts';
import { base64ToInt16, int16ToBase64 } from './pcm';

export const LIVE_HOST = 'generativelanguage.googleapis.com';
export const INPUT_MIME = 'audio/pcm;rate=16000';

/** The socket URL. The key goes in the `key` query parameter and nowhere else. */
export function liveUrl(apiKey: string, apiVersion: string, host: string = LIVE_HOST): string {
  const path = `/ws/google.ai.generativelanguage.${apiVersion}.GenerativeService.BidiGenerateContent`;
  return `wss://${host}${path}?key=${encodeURIComponent(apiKey)}`;
}

/**
 * The first message on the socket. `model` is the bare ID from the model config.
 * `systemInstruction`, when given, goes directly under `setup` as `{ parts: [{ text }] }`
 * (docs/gemini-notes.md 1.1 and 1.3). The app sends none: in an A/B experiment
 * (scripts/live/instruction-probe.ts) an instruction to "translate everything" made each
 * session also emit text in the other language, broke two control fixtures and slowed the
 * first output, and the targets it seemed to fix were fixed just as well without it.
 */
export function setupMessage(model: string, targetLanguage: LanguageCode, systemInstruction?: string): Record<string, unknown> {
  return {
    setup: {
      model: model.startsWith('models/') ? model : `models/${model}`,
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      generationConfig: {
        responseModalities: ['AUDIO'],
        translationConfig: { targetLanguageCode: targetLanguage, echoTargetLanguage: false },
      },
      ...(systemInstruction ? { systemInstruction: { parts: [{ text: systemInstruction }] } } : {}),
    },
  };
}

/** One 16 kHz PCM16 frame as a `realtimeInput` message, serialised. */
export function audioMessage(frame: Int16Array): string {
  return JSON.stringify({ realtimeInput: { audio: { data: int16ToBase64(frame), mimeType: INPUT_MIME } } });
}

export interface Transcript {
  text: string;
  languageCode: string;
}

/** What one server message carried, in the order the client should apply it. */
export interface ParsedServerMessage {
  setupComplete: boolean;
  input: Transcript | null;
  output: Transcript | null;
  /** Decoded 24 kHz PCM16 parts. */
  audio: Int16Array[];
  /** Present when the server sent `goAway`. Milliseconds left, or null if unstated. */
  goAway: { timeLeftMs: number | null } | null;
  /**
   * True for the bookkeeping messages a working session sends about once a second
   * (`usageMetadata`, `sessionResumptionUpdate`). A session that stops sending them, and
   * transcripts, while audio keeps flowing has stalled (observed: 137 s of only silent audio).
   */
  progress: boolean;
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

function transcript(value: unknown): Transcript | null {
  if (!isObject(value)) return null;
  const text = typeof value.text === 'string' ? value.text : '';
  if (text === '') return null; // many messages carry only a languageCode
  return { text, languageCode: typeof value.languageCode === 'string' ? value.languageCode : '' };
}

/** A protobuf Duration in JSON: `"50s"`, `"49.5s"`, or `{ seconds, nanos }`. */
export function parseDurationMs(value: unknown): number | null {
  if (typeof value === 'string') {
    const match = /^(-?\d+(?:\.\d+)?)s$/.exec(value.trim());
    return match ? Math.round(Number(match[1]) * 1000) : null;
  }
  if (isObject(value)) {
    const seconds = Number(value.seconds ?? 0);
    const nanos = Number(value.nanos ?? 0);
    if (Number.isFinite(seconds) && Number.isFinite(nanos)) return Math.round(seconds * 1000 + nanos / 1e6);
  }
  return null;
}

/**
 * Read one server message. `audioDecoder` turns an inline-data part into samples; the
 * replay tool passes one that rebuilds audio from a recorded length and peak.
 */
export function parseServerMessage(
  message: unknown,
  audioDecoder: (inlineData: Json) => Int16Array | null = decodeInlineAudio,
): ParsedServerMessage {
  const parsed: ParsedServerMessage = { setupComplete: false, input: null, output: null, audio: [], goAway: null, progress: false };
  if (!isObject(message)) return parsed;
  if ('setupComplete' in message) parsed.setupComplete = true;
  if ('usageMetadata' in message || 'sessionResumptionUpdate' in message) parsed.progress = true;
  if (isObject(message.goAway)) parsed.goAway = { timeLeftMs: parseDurationMs(message.goAway.timeLeft) };
  const content = message.serverContent;
  if (isObject(content)) {
    parsed.input = transcript(content.inputTranscription);
    parsed.output = transcript(content.outputTranscription);
    const turn = content.modelTurn;
    if (isObject(turn) && Array.isArray(turn.parts)) {
      for (const part of turn.parts) {
        if (!isObject(part) || !isObject(part.inlineData)) continue;
        const samples = audioDecoder(part.inlineData);
        if (samples) parsed.audio.push(samples);
      }
    }
  }
  return parsed;
}

function decodeInlineAudio(inlineData: Json): Int16Array | null {
  const mime = typeof inlineData.mimeType === 'string' ? inlineData.mimeType : '';
  if (!mime.startsWith('audio/pcm') || typeof inlineData.data !== 'string') return null;
  return base64ToInt16(inlineData.data);
}

/** Remove the key, in any form, from text that might be shown, logged or thrown. */
export function scrubSecret(text: string, secret: string): string {
  let out = text;
  if (secret) {
    out = out.split(secret).join('[key]');
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret) out = out.split(encoded).join('[key]');
  }
  return out.replace(/([?&]key=)[^&\s"'#]*/g, '$1[key]');
}
