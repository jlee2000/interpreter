import type { ConversationRow, EngineStatus, LanguageCode } from '../../contracts';

/** Pure helpers shared by the conversation controller and screen. */

/** "EN → JA", built from the language codes. */
export function directionLabel(source: LanguageCode, target: LanguageCode): string {
  return `${source.toUpperCase()} → ${target.toUpperCase()}`;
}

/** The side of the row written in the partner language, or null when neither side is. */
export function partnerSide(row: ConversationRow, partnerCode: LanguageCode): string | null {
  if (row.sourceLanguage === partnerCode) return row.original;
  if (row.targetLanguage === partnerCode) return row.translation;
  return null;
}

/**
 * The latest row by start time (`at`) translated into the partner language that has some
 * translation yet. On equal `at` the later one in the list wins. Does not rely on list order.
 */
export function latestToPartner(rows: readonly ConversationRow[], partnerCode: LanguageCode): ConversationRow | null {
  let latest: ConversationRow | null = null;
  for (const row of rows) {
    if (row.targetLanguage !== partnerCode || row.translation.trim() === '') continue;
    if (latest === null || !(row.at < latest.at)) latest = row;
  }
  return latest;
}

export const STATUS_TEXT: Record<EngineStatus, string> = {
  idle: 'Idle',
  starting: 'Starting',
  listening: 'Listening',
  translating: 'Translating',
  speaking: 'Speaking',
  reconnecting: 'Reconnecting',
  stopped: 'Idle',
};

const TITLE_LENGTH = 48;

/** Short label for the history list: the first words of the first row. */
export function sessionTitle(row: ConversationRow): string {
  const text = (row.original.trim() || row.translation.trim()).replace(/\s+/g, ' ');
  const characters = Array.from(text);
  if (characters.length <= TITLE_LENGTH) return text;
  return `${characters.slice(0, TITLE_LENGTH - 1).join('').trimEnd()}…`;
}

/** A random UUID. `crypto.randomUUID` exists only in secure contexts, so build one by hand otherwise. */
export function newId(): string {
  const cryptoApi: Crypto | undefined = typeof globalThis.crypto === 'undefined' ? undefined : globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    try {
      return cryptoApi.randomUUID();
    } catch {
      // Falls through to the manual version below.
    }
  }
  const bytes = new Uint8Array(16);
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  }
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
