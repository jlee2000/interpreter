import type { Settings } from '../contracts';
import { DEFAULT_PARTNER } from './languages';

/**
 * What a fresh install starts with. Stored settings are merged over these.
 * This lives apart from languages.ts so that changing a default does not touch
 * the language configuration the engines and their tests depend on.
 */
export const DEFAULT_SETTINGS: Settings = {
  partnerLanguage: DEFAULT_PARTNER,
  register: 'polite',
  // Standard, not Live: on the same test audio the Standard engine translated every
  // utterance correctly and the Live engine about seven in ten (DECISIONS.md, D-022).
  engine: 'standard',
  speechOutput: true,
  showReadings: false,
};
