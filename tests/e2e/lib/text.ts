/** Language checks by Unicode script: the tests never assert exact model wording. */

const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー々〆]/u;
const LETTER = /\p{L}/u;
const LATIN = /\p{Script=Latin}/u;

function letters(text: string): string[] {
  return Array.from(text).filter((char) => LETTER.test(char));
}

/** Share of letters that are kana or kanji, from 0 to 1. */
export function japaneseShare(text: string): number {
  const all = letters(text);
  if (all.length === 0) return 0;
  return all.filter((char) => JAPANESE.test(char)).length / all.length;
}

/** Share of letters that are Latin, from 0 to 1. */
export function latinShare(text: string): number {
  const all = letters(text);
  if (all.length === 0) return 0;
  return all.filter((char) => LATIN.test(char)).length / all.length;
}

/** Japanese, not Chinese: mostly Japanese script and at least one kana. */
export function looksJapanese(text: string): boolean {
  return KANA.test(text) && japaneseShare(text) >= 0.8;
}

/** English with no Japanese in it at all. */
export function looksEnglish(text: string): boolean {
  return !KANA.test(text) && latinShare(text) >= 0.9;
}

/** Mostly English: allows a quoted Japanese word or name, as a gist or a translation may hold. */
export function mostlyEnglish(text: string): boolean {
  return latinShare(text) >= 0.7;
}

/** A short description of a text's script mix, for failure messages. */
export const describeScript = (text: string): string =>
  `${Array.from(text).length} chars, ${Math.round(japaneseShare(text) * 100)}% Japanese script, ${Math.round(latinShare(text) * 100)}% Latin`;
