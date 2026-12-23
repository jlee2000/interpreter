import type { LanguageConfig } from '../contracts';

/**
 * JSON Schemas for structured output (`responseJsonSchema`, docs/gemini-notes.md section 3).
 * Output keys come in schema order, so each schema lists fields in the order the model
 * should decide them. Nullable fields use `{"type": ["string", "null"]}`.
 */

type Schema = Record<string, unknown>;

const nullableString = (description: string): Schema => ({ type: ['string', 'null'], description });

function messagesSchema(sides: readonly string[], sideField: 'speaker' | 'side', sideDescription: string): Schema {
  return {
    type: 'object',
    properties: {
      messages: {
        type: 'array',
        description: 'Every message, in order.',
        items: {
          type: 'object',
          properties: {
            [sideField]: { type: 'string', enum: [...sides], description: sideDescription },
            original: { type: 'string', description: 'The message exactly as written.' },
            intent: { type: 'string', description: 'What the writer actually means, in a few plain words.' },
            english: { type: 'string', description: 'Natural, faithful translation that carries the intent.' },
            note: nullableString('Only where tone, slang or ambiguity changes the meaning; otherwise null.'),
          },
          required: [sideField, 'original', 'intent', 'english', 'note'],
        },
      },
      gist: { type: 'string', description: 'One or two sentences.' },
    },
    required: ['messages', 'gist'],
  };
}

export const READ_TEXT_SCHEMA = messagesSchema(
  ['them', 'me', 'unknown'],
  'speaker',
  'Who wrote it, from the speaker labels; "unknown" when there are none.',
);

export const READ_SCREENSHOTS_SCHEMA = messagesSchema(
  ['them', 'me'],
  'side',
  '"them" for a left-side bubble, "me" for a right-side bubble.',
);

const KEEP = {
  type: 'string',
  description: 'Working field: who does what, each thing named, every number and the speech act, in a few words.',
};

export const WRITE_REPLY_SCHEMA: Schema = {
  type: 'object',
  properties: { keep: KEEP, reply: { type: 'string', description: 'Only the message to send.' } },
  required: ['keep', 'reply'],
};

export const REPLY_ALTERNATIVES_SCHEMA: Schema = {
  type: 'object',
  properties: {
    keep: KEEP,
    alternatives: {
      type: 'array',
      items: { type: 'string' },
      minItems: 2,
      maxItems: 2,
      description: 'Exactly two other phrasings, each different from the current version and from each other.',
    },
  },
  required: ['keep', 'alternatives'],
};

export const BACK_TRANSLATE_SCHEMA: Schema = {
  type: 'object',
  properties: { english: { type: 'string', description: 'Only the translation.' } },
  required: ['english'],
};

export const READING_SCHEMA: Schema = {
  type: 'object',
  properties: { reading: { type: 'string', description: 'Only the reading.' } },
  required: ['reading'],
};

export function explainSchema(partner: LanguageConfig): Schema {
  const item: Schema = {
    type: 'object',
    properties: {
      surface: { type: 'string', description: 'As it appears in the message.' },
      ...(partner.reading ? { reading: { type: 'string', description: `${partner.reading.name} reading.` } } : {}),
      meaning: { type: 'string', description: 'Meaning in this message.' },
      note: nullableString('Only where useful; otherwise null.'),
    },
    required: ['surface', ...(partner.reading ? ['reading'] : []), 'meaning', 'note'],
  };
  return {
    type: 'object',
    properties: { items: { type: 'array', items: item, description: 'In the order they appear.' } },
    required: ['items'],
  };
}

/** `none` lets the model say there was no intelligible speech. */
export function utteranceLanguages(home: LanguageConfig, partner: LanguageConfig): string[] {
  return [home.code, partner.code, 'other', 'none'];
}

export function utteranceSchema(home: LanguageConfig, partner: LanguageConfig, withReading: boolean): Schema {
  return {
    type: 'object',
    properties: {
      detectedLanguage: {
        type: 'string',
        enum: utteranceLanguages(home, partner),
        description: '"none" when the audio holds no intelligible speech.',
      },
      transcript: { type: 'string', description: 'Exactly what is said; empty when there is no speech.' },
      translation: { type: 'string', description: 'Into the other language of the pair; empty when there is no speech.' },
      ...(withReading ? { reading: { type: 'string', description: 'Reading of the side in the partner language.' } } : {}),
    },
    required: ['detectedLanguage', 'transcript', 'translation', ...(withReading ? ['reading'] : [])],
  };
}
