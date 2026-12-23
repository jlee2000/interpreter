/**
 * Transcript text from the Live API arrives as deltas. These helpers join them into
 * display text. They work on scripts, not on named languages.
 */

/**
 * Scripts written without spaces between words: Han, Hiragana, Katakana, their
 * punctuation and full-width forms. Hangul is deliberately not here: it uses spaces.
 */
const NO_SPACE_SCRIPT =
  '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3000-\\u303f\\u30fc\\uff01-\\uff60\\uff61-\\uff65';
const NO_SPACE_CHAR = new RegExp(`[${NO_SPACE_SCRIPT}]`, 'u');
/** Whitespace with a no-space-script character on at least one side. */
const SPACE_NEXT_TO_NO_SPACE_SCRIPT = new RegExp(
  `(?<=[${NO_SPACE_SCRIPT}])\\s+(?=\\S)|(?<=\\S)\\s+(?=[${NO_SPACE_SCRIPT}])`,
  'gu',
);
/**
 * Clean a transcript for display and comparison: collapse whitespace, remove the
 * spaces the Live API puts between words of scripts that do not use them
 * (`"今日 は"` → `"今日は"`, `"かかり ます か ?"` → `"かかりますか?"`), and trim.
 */
export function cleanTranscript(raw: string): string {
  let text = raw.replace(/\s+/g, ' ').trim();
  if (NO_SPACE_CHAR.test(text)) text = text.replace(SPACE_NEXT_TO_NO_SPACE_SCRIPT, '');
  return text;
}

/**
 * Append one delta to accumulated raw text. English deltas usually carry their own leading
 * space; when one is missing between two words, add it.
 */
export function appendDelta(accumulated: string, delta: string): string {
  if (accumulated === '') return delta;
  if (/[.,!?;:]$/.test(accumulated) && /^\p{Script=Latin}/u.test(delta)) return `${accumulated} ${delta}`;
  // Two words of a spaced script with no space between them: deltas from a new session
  // (after a reconnect) start without the leading space.
  if (/[\p{Script=Latin}\d]$/u.test(accumulated) && /^[\p{Script=Latin}\d]/u.test(delta)) return `${accumulated} ${delta}`;
  return accumulated + delta;
}

/** True when the text holds at least one letter or digit (not only punctuation or spaces). */
export function hasWords(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

/** Primary language subtag, lower case: `ja-JP` → `ja`. */
export function primaryLanguage(code: string | undefined): string {
  return (code ?? '').split(/[-_]/)[0]?.toLowerCase() ?? '';
}
