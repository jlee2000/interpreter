import type { LanguageCode, LanguageConfig, Settings } from '../contracts';

/**
 * The language pair is configuration. To add a partner language, add an entry to
 * PARTNER_LANGUAGES: it then appears in Settings and every prompt adapts to it.
 * Nothing else in the code names a specific language.
 */

export const HOME_LANGUAGE: LanguageConfig = {
  code: 'en',
  name: 'English',
  nativeName: 'English',
  speechLocale: 'en-US',
  reading: null,
  registers: {
    casual: 'relaxed, as between friends',
    polite: 'courteous everyday wording',
    formal: 'formal, professional wording',
  },
};

export const PARTNER_LANGUAGES: LanguageConfig[] = [
  {
    code: 'ja',
    name: 'Japanese',
    nativeName: '日本語',
    speechLocale: 'ja-JP',
    reading: {
      name: 'Romaji',
      instruction:
        'Modified Hepburn romaji with macrons for long vowels (ō, ū), words separated by spaces, particles written as pronounced (wa, e, o).',
    },
    registers: {
      casual:
        'plain form (タメ口) as used between friends: だ/である omitted where natural, no です/ます, casual particles and contractions are fine',
      polite: 'です/ます polite form (丁寧語), friendly and natural, no heavy honorifics',
      formal:
        'formal honorific language (敬語): 尊敬語 and 謙譲語 where appropriate, as written to a customer or a superior',
    },
    chatLabels: { them: ['相手'], me: ['自分', '私'] },
  },
  {
    code: 'ko',
    name: 'Korean',
    nativeName: '한국어',
    speechLocale: 'ko-KR',
    reading: {
      name: 'Romanization',
      instruction: 'Revised Romanization of Korean, words separated by spaces.',
    },
    registers: {
      casual: '반말 (해체), as used between close friends',
      polite: '해요체, polite everyday speech',
      formal: '합쇼체 with honorifics, as used with a customer or a superior',
    },
    chatLabels: { them: ['상대'], me: ['나'] },
  },
];

export const DEFAULT_PARTNER: LanguageCode = 'ja';

export const DEFAULT_SETTINGS: Settings = {
  partnerLanguage: DEFAULT_PARTNER,
  register: 'polite',
  engine: 'auto',
  speechOutput: true,
  showReadings: false,
};

export function partnerByCode(code: LanguageCode): LanguageConfig {
  const found = PARTNER_LANGUAGES.find((language) => language.code === code);
  if (found) return found;
  const fallback = PARTNER_LANGUAGES[0];
  if (!fallback) throw new Error('No partner languages are configured');
  return fallback;
}

export function languageByCode(code: LanguageCode): LanguageConfig | undefined {
  if (code === HOME_LANGUAGE.code) return HOME_LANGUAGE;
  return PARTNER_LANGUAGES.find((language) => language.code === code);
}
