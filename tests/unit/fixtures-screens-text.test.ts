// Checks the screenshot fixtures (AT-2) and the hand-written text fixtures (AT-1, AT-3, Read-from-text).
// Regenerate screenshots with: npx tsx scripts/fixtures/gen-screens.ts

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type {
  PastedThreadFixture,
  ReplyFixture,
  ScreenFixture,
  ScreenManifest,
  TextMessageFixture,
} from '../lib/types';

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
const SCREENS_DIR = join(FIXTURES, 'screens');
const TEXT_DIR = join(FIXTURES, 'text');

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

const manifest = readJson<ScreenManifest>(join(SCREENS_DIR, 'manifest.json'));
const screens: ScreenFixture[] = manifest.fixtures;
const at1 = readJson<TextMessageFixture[]>(join(TEXT_DIR, 'at1-messages.json'));
const at3 = readJson<ReplyFixture[]>(join(TEXT_DIR, 'at3-replies.json'));
const threads = readJson<PastedThreadFixture[]>(join(TEXT_DIR, 'pasted-thread.json'));

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Width and height from the IHDR chunk, which must directly follow the PNG signature. */
function pngSize(path: string): { width: number; height: number } {
  const bytes = readFileSync(path);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error(`${path} is not a PNG`);
  if (bytes.toString('ascii', 12, 16) !== 'IHDR') throw new Error(`${path} has no IHDR chunk first`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

const PICTOGRAPHIC = /\p{Extended_Pictographic}/u;
const EMOJI_PARTS = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f|\u20e3|\s/gu;
const JAPANESE = /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u;
const isEmojiOnly = (text: string) => PICTOGRAPHIC.test(text) && text.replace(EMOJI_PARTS, '') === '';
const chars = (text: string) => [...text].length;

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/** Any run of digits and phone separators holding seven or more digits. */
function hasPhoneLikeRun(text: string): boolean {
  const normalised = text.normalize('NFKC');
  for (const match of normalised.matchAll(/\+?\d[\d\s().-]*\d/g)) {
    if (match[0].replace(/\D/g, '').length >= 7) return true;
  }
  return false;
}

function allStrings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(allStrings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(allStrings);
  return [];
}

const allScreenMessages = screens.flatMap((f) => f.messages);
const withFeature = (feature: string) => screens.filter((f) => f.features.includes(feature));

describe('screenshot fixtures (AT-2)', () => {
  it('has at least 10 fixtures, at least 4 per theme', () => {
    expect(screens.length).toBeGreaterThanOrEqual(10);
    expect(screens.filter((f) => f.theme === 'light').length).toBeGreaterThanOrEqual(4);
    expect(screens.filter((f) => f.theme === 'dark').length).toBeGreaterThanOrEqual(4);
    expect(manifest.generatedWith).toMatch(/gen-screens/);
  });

  it.each(screens.map((f) => [f.id, f] as const))('%s is an iPhone-size PNG that exists', (_id, f) => {
    expect(f.file.endsWith('.png')).toBe(true);
    const path = join(SCREENS_DIR, f.file);
    expect(existsSync(path)).toBe(true);
    expect({ width: f.width, height: f.height, deviceScaleFactor: f.deviceScaleFactor }).toEqual({
      width: 390,
      height: 844,
      deviceScaleFactor: 3,
    });
    expect(pngSize(path)).toEqual({ width: 1170, height: 2532 });
  });

  it.each(screens.map((f) => [f.id, f] as const))('%s has 4 to 9 complete messages from both sides', (_id, f) => {
    expect(f.messages.length).toBeGreaterThanOrEqual(4);
    expect(f.messages.length).toBeLessThanOrEqual(9);
    expect(f.messages.some((m) => m.side === 'me')).toBe(true);
    expect(f.messages.some((m) => m.side === 'them')).toBe(true);
    for (const m of f.messages) {
      expect(['me', 'them']).toContain(m.side);
      expect(m.text.trim()).not.toBe('');
      expect(m.referenceEnglish.trim()).not.toBe('');
      // Timestamps and date separators are decoration, not messages.
      expect(m.text).not.toMatch(/^(\d{1,2}:\d{2}|今日|昨日|\d{1,2}月\d{1,2}日(\([^)]*\))?)$/);
    }
  });

  it('covers every required feature on at least the stated number of fixtures', () => {
    const required: Record<string, number> = {
      emoji: 1,
      'emoji-only': 1,
      long: 2,
      multiline: 2,
      casual: 1,
      slang: 1,
      particles: 1,
      polite: 1,
      'english-me': 1,
      'consecutive-same-side': 1,
      numbers: 1,
      time: 1,
      price: 1,
      'place-name': 1,
    };
    for (const [feature, min] of Object.entries(required)) {
      expect(withFeature(feature).length, feature).toBeGreaterThanOrEqual(min);
    }
    // Layout variety, so the reader is not tuned to one look.
    expect(new Set(screens.flatMap((f) => f.features.filter((x) => x.startsWith('layout-scheme-')))).size).toBeGreaterThanOrEqual(2);
    expect(withFeature('layout-avatars').length).toBeGreaterThan(0);
    expect(withFeature('layout-no-avatars').length).toBeGreaterThan(0);
    expect(withFeature('layout-timestamps-none').length).toBeLessThan(screens.length);
  });

  it('feature tags match the message content', () => {
    for (const f of withFeature('long')) {
      expect(f.messages.some((m) => chars(m.text) > 80), f.id).toBe(true);
    }
    for (const f of withFeature('multiline')) expect(f.messages.some((m) => m.text.includes('\n')), f.id).toBe(true);
    for (const f of withFeature('emoji-only')) expect(f.messages.some((m) => isEmojiOnly(m.text)), f.id).toBe(true);
    for (const f of withFeature('emoji')) expect(f.messages.some((m) => PICTOGRAPHIC.test(m.text)), f.id).toBe(true);
    for (const f of withFeature('consecutive-same-side')) {
      expect(f.messages.some((m, i) => f.messages[i - 1]?.side === m.side), f.id).toBe(true);
    }
    for (const f of withFeature('english-me')) {
      const mine = f.messages.filter((m) => m.side === 'me' && !isEmojiOnly(m.text));
      const theirs = f.messages.filter((m) => m.side === 'them' && !isEmojiOnly(m.text));
      expect(mine.every((m) => !JAPANESE.test(m.text) && m.text === m.referenceEnglish), f.id).toBe(true);
      expect(theirs.every((m) => JAPANESE.test(m.text)), f.id).toBe(true);
    }
  });

  it('includes the required message content across the set', () => {
    const texts = allScreenMessages.map((m) => m.text);
    expect(texts.filter((t) => chars(t) > 80).length).toBeGreaterThanOrEqual(2);
    expect(texts.filter((t) => t.includes('\n')).length).toBeGreaterThanOrEqual(2);
    expect(texts.some(isEmojiOnly)).toBe(true);
    expect(texts.some((t) => PICTOGRAPHIC.test(t) && !isEmojiOnly(t))).toBe(true);
    for (const particle of ['ね', 'よ', 'かな', 'じゃん', 'っす']) {
      expect(texts.some((t) => t.includes(particle)), particle).toBe(true);
    }
    expect(texts.some((t) => /です|ます/.test(t))).toBe(true);
    // One message with numbers, a time and a price together.
    expect(texts.some((t) => /\d{1,2}(:\d{2}|時)/.test(t) && /\d[\d,]*円/.test(t))).toBe(true);
  });
});

describe('text fixtures', () => {
  it('AT-1 has exactly 20 messages with every field filled', () => {
    expect(at1).toHaveLength(20);
    for (const f of at1) {
      expect(f.id.trim(), 'id').not.toBe('');
      expect(f.text.trim(), f.id).not.toBe('');
      expect(JAPANESE.test(f.text), f.id).toBe(true);
      expect(f.referenceEnglish.trim(), f.id).not.toBe('');
      expect(JAPANESE.test(f.referenceEnglish), f.id).toBe(false);
      expect(f.features.length, f.id).toBeGreaterThan(0);
      expect(f.mustConvey?.trim(), f.id).toBeTruthy();
    }
  });

  it('AT-1 covers slang, emoji, particles, polite forms, refusals, dropped subjects and numbers', () => {
    const tagged = (feature: string) => at1.filter((f) => f.features.includes(feature)).length;
    expect(tagged('slang')).toBeGreaterThanOrEqual(4);
    expect(tagged('emoji')).toBeGreaterThanOrEqual(2);
    expect(tagged('particle')).toBeGreaterThanOrEqual(5);
    expect(tagged('polite')).toBeGreaterThanOrEqual(2);
    expect(tagged('indirect-refusal')).toBeGreaterThanOrEqual(2);
    expect(tagged('dropped-subject')).toBeGreaterThanOrEqual(2);
    expect(tagged('numbers')).toBeGreaterThanOrEqual(1);
    expect(tagged('literal-misleading')).toBeGreaterThanOrEqual(2);
    expect(tagged('yabai-positive')).toBeGreaterThanOrEqual(1);
    expect(tagged('yabai-negative')).toBeGreaterThanOrEqual(1);

    const texts = at1.map((f) => f.text);
    const required = [
      'りょ', 'あざす', 'それな', 'ワンチャン', 'やばい', '草',
      'ね', 'よ', 'よね', 'かな', 'っけ', 'じゃん', 'さ',
      'です', 'いただけますか', '恐れ入りますが', 'よろしくお願いいたします',
      'ちょっと…', '難しいかもしれません',
    ];
    for (const fragment of required) expect(texts.some((t) => t.includes(fragment)), fragment).toBe(true);
    expect(texts.some((t) => /[^A-Za-z]w$/.test(t))).toBe(true);
  });

  it('AT-3 has exactly 15 English replies', () => {
    expect(at3).toHaveLength(15);
    for (const f of at3) {
      expect(f.id.trim(), 'id').not.toBe('');
      expect(f.english.trim(), f.id).not.toBe('');
      expect(JAPANESE.test(f.english), f.id).toBe(false);
    }
    expect(at3.some((f) => f.english === 'Sounds good!')).toBe(true);
    expect(at3.some((f) => /swamped/.test(f.english))).toBe(true);
    expect(at3.some((f) => /\d/.test(f.english) && /yen/.test(f.english))).toBe(true);
    expect(at3.some((f) => (f.english.match(/[.!?](\s|$)/g) ?? []).length === 2)).toBe(true);
  });

  it('pasted threads: one labelled with timestamps, one unlabelled, messages in order', () => {
    expect(threads).toHaveLength(2);
    for (const t of threads) {
      const lines = t.pasted.split('\n').filter((l) => l.trim() !== '');
      expect(lines.length, t.id).toBeGreaterThanOrEqual(5);
      expect(lines.length, t.id).toBeLessThanOrEqual(8);
      expect(t.messages.length, t.id).toBe(lines.length);
      let cursor = 0;
      for (const m of t.messages) {
        expect(['them', 'me', 'unknown']).toContain(m.speaker);
        expect(m.text.trim(), t.id).not.toBe('');
        expect(m.referenceEnglish.trim(), t.id).not.toBe('');
        const at = t.pasted.indexOf(m.text, cursor);
        expect(at, `${t.id}: "${m.text}" in order`).toBeGreaterThanOrEqual(cursor);
        cursor = at + m.text.length;
      }
    }
    const labelled = threads.filter((t) => /相手[:：]/.test(t.pasted) && /自分[:：]/.test(t.pasted));
    expect(labelled).toHaveLength(1);
    expect(labelled[0]?.pasted).toMatch(/\d{1,2}:\d{2}/);
    expect(labelled[0]?.messages.every((m) => m.speaker !== 'unknown')).toBe(true);
    const unlabelled = threads.filter((t) => t.messages.every((m) => m.speaker === 'unknown'));
    expect(unlabelled).toHaveLength(1);
    expect(unlabelled[0]?.pasted).not.toMatch(/相手|自分/);
  });
});

describe('all screen and text fixtures', () => {
  it('ids are unique', () => {
    const ids = [...screens, ...at1, ...at3, ...threads].map((f) => f.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('contain no email address or phone-number-like digit run', () => {
    // `generatedWith` is tool metadata: its version numbers would read as a digit run.
    expect(EMAIL.test(manifest.generatedWith)).toBe(false);
    const strings = allStrings([screens, at1, at3, threads]);
    expect(strings.length).toBeGreaterThan(100);
    for (const s of strings) {
      expect(EMAIL.test(s), s).toBe(false);
      expect(hasPhoneLikeRun(s), s).toBe(false);
    }
  });
});
