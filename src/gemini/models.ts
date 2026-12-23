import type { ModelConfig } from '../contracts';

/**
 * The one place for Gemini model IDs and per-role thinking settings.
 * Every value comes from docs/gemini-notes.md, "Recommended model config" (read 2026-12-22).
 * A change here starts with a change to the notes.
 */
export const MODELS: ModelConfig = {
  // Notes, Quick reference "API version" and section 8: SDK 3.12 defaults to v1, which breaks Live.
  apiVersion: 'v1beta',
  // Notes, section 1.1: stable; fallback ID 'gemini-3.5-live-translate-preview' (preview, previous generation).
  liveTranslate: 'gemini-4-live-translate',
  // Notes, section 2 and "Recommended model config": translation, replies, back-translation, readings, gloss.
  text: 'gemini-3.5-flash-lite',
  // Notes, section 2.1 (E8) and "Recommended model config": chat screenshots.
  vision: 'gemini-helium',
  // Notes, section 2.1 (E7) and "Recommended model config": Standard engine utterance WAV to JSON.
  audio: 'gemini-3.5-flash-lite',
  // Notes, "Recommended model config": test grading only, a different and stronger model than the one graded.
  judge: 'gemini-helium',
  // Notes, section 4: passed as config.thinkingConfig. The Live model takes no thinking setting.
  thinking: {
    text: { thinkingLevel: 'MINIMAL' },
    vision: { thinkingLevel: 'LOW' },
    audio: { thinkingLevel: 'MINIMAL' },
    judge: { thinkingLevel: 'LOW' },
  },
};
