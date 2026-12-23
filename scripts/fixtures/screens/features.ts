// Features that can be read off the message text, so the manifest cannot drift from the content.

import type { MessageItem, ScreenSpec } from './conversations';

const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
// Pictographs plus the joiners and modifiers that build emoji sequences.
const EMOJI_PARTS = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f|\u20e3|\s/gu;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;

export const LONG_MESSAGE_CHARS = 80;

export function charCount(text: string): number {
  return [...text].length;
}

export function hasEmoji(text: string): boolean {
  return PICTOGRAPHIC.test(text);
}

export function isEmojiOnly(text: string): boolean {
  return hasEmoji(text) && text.replace(EMOJI_PARTS, '') === '';
}

export function isLong(text: string): boolean {
  return charCount(text) > LONG_MESSAGE_CHARS;
}

export function isMultiline(text: string): boolean {
  return text.includes('\n');
}

export function hasJapanese(text: string): boolean {
  return JAPANESE.test(text);
}

export function messagesOf(spec: ScreenSpec): MessageItem[] {
  return spec.items.filter((item): item is MessageItem => item.kind === 'message');
}

/** Content features derived from the text, plus layout features prefixed with `layout-`. */
export function deriveFeatures(spec: ScreenSpec): string[] {
  const messages = messagesOf(spec);
  const derived = new Set<string>(spec.features);

  if (messages.some((m) => hasEmoji(m.text))) derived.add('emoji');
  if (messages.some((m) => isEmojiOnly(m.text))) derived.add('emoji-only');
  if (messages.some((m) => isLong(m.text))) derived.add('long');
  if (messages.some((m) => isMultiline(m.text))) derived.add('multiline');
  if (messages.some((m, i) => i > 0 && messages[i - 1]?.side === m.side)) {
    derived.add('consecutive-same-side');
  }
  const mine = messages.filter((m) => m.side === 'me' && !isEmojiOnly(m.text));
  const theirs = messages.filter((m) => m.side === 'them' && !isEmojiOnly(m.text));
  if (
    mine.length > 0 &&
    mine.every((m) => !hasJapanese(m.text) && /[A-Za-z]/.test(m.text)) &&
    theirs.every((m) => hasJapanese(m.text))
  ) {
    derived.add('english-me');
  }

  derived.add(`layout-scheme-${spec.scheme}`);
  derived.add(spec.avatars ? 'layout-avatars' : 'layout-no-avatars');
  derived.add(`layout-timestamps-${spec.timestamps}`);
  derived.add(`layout-anchor-${spec.anchor}`);
  if (spec.bigEmoji && messages.some((m) => isEmojiOnly(m.text))) derived.add('layout-big-emoji');

  return [...derived].sort();
}
