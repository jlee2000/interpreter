import { describe, expect, it } from 'vitest';
import { sessionToMarkdown } from '../../../src/features/history/store';
import { conversationSession, textSession } from './sessions';

describe('sessionToMarkdown', () => {
  it('starts with a title line holding kind, date and time, then partner, mode and engine', () => {
    const markdown = sessionToMarkdown(conversationSession());
    const lines = markdown.split('\n');
    expect(lines[0]).toBe('# Conversation, 2026-12-22 21:30');
    expect(lines[2]).toBe('Partner language: Japanese (日本語) · Mode: Two-way · Engine: Live');
  });

  it('leaves out mode and engine when the session has none', () => {
    const markdown = sessionToMarkdown(textSession());
    expect(markdown.split('\n')[0]).toBe('# Text, 2026-12-21 09:05');
    expect(markdown).toContain('\nPartner language: Japanese (日本語)\n');
    expect(markdown).not.toContain('Mode:');
    expect(markdown).not.toContain('Engine:');
  });

  it('writes conversation rows as direction blocks with original, translation and reading', () => {
    const markdown = sessionToMarkdown(conversationSession());
    expect(markdown).toContain(
      [
        '**EN → JA** · 21:30:05',
        'Original: Where is the station?',
        'Translation: 駅はどこですか？',
        'Reading: Eki wa doko desu ka?',
      ].join('  \n'),
    );
    // The second row has no reading, and its own line breaks survive as hard breaks.
    expect(markdown).toContain(
      [
        '**JA → EN** · 21:30:12',
        'Original: まっすぐ行って、',
        '右です。',
        'Translation: Go straight,',
        'then it is on the right.',
      ].join('  \n'),
    );
    expect(markdown.match(/Reading:/g)).toHaveLength(1);
  });

  it('writes a Read result with the gist and every message with speaker, original, English and note', () => {
    const markdown = sessionToMarkdown(textSession());
    expect(markdown).toContain('### Read (screenshots)\n\nGist: A friend asks about plans for tomorrow.');
    expect(markdown).toContain('**Them:** 明日の予定どう？  \nEnglish: How are your plans for tomorrow?');
    expect(markdown).toContain(
      "**Them:** ひまなら遊ぼうよ  \nEnglish: If you're free, let's hang out  \nNote: Casual and friendly.",
    );
    expect(markdown).toContain('**Me:** Sounds good  \nEnglish: Sounds good');
    const order = ['明日の予定どう？', 'ひまなら遊ぼうよ', 'Sounds good'].map((text) => markdown.indexOf(`** ${text}`));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('labels pasted text input', () => {
    const session = textSession();
    const read = session.entries[0];
    if (read?.type !== 'read') throw new Error('fixture changed');
    const markdown = sessionToMarkdown({ ...session, entries: [{ ...read, input: 'text' }] });
    expect(markdown).toContain('### Read (pasted text)');
  });

  it('writes a reply with register, English, reply, reading and back-translation', () => {
    const markdown = sessionToMarkdown(textSession());
    expect(markdown).toContain(
      [
        '### Reply (Casual)\n\nEnglish: Sure, I am free after noon.',
        'Reply: いいよ、お昼から空いてるよ。',
        'Reading: Ii yo, ohiru kara aiteru yo.',
        "Back-translation: Sure, I'm free from noon.",
      ].join('  \n'),
    );
  });

  it('skips optional reply fields that are missing', () => {
    const markdown = sessionToMarkdown(
      textSession({ entries: [{ type: 'reply', english: 'Thanks', reply: 'ありがとうございます', register: 'polite' }] }),
    );
    expect(markdown).toContain('### Reply (Polite)\n\nEnglish: Thanks  \nReply: ありがとうございます\n');
    expect(markdown).not.toContain('Back-translation');
    expect(markdown).not.toContain('Reading');
  });

  it('handles a session with no entries and an unknown language code', () => {
    const markdown = sessionToMarkdown(textSession({ partnerLanguage: 'zz', entries: [] }));
    expect(markdown).toContain('Partner language: ZZ');
    expect(markdown).toContain('_No entries._');
  });

  it('separates entries with blank lines and ends with a newline', () => {
    const markdown = sessionToMarkdown(textSession());
    expect(markdown.endsWith('\n')).toBe(true);
    expect(markdown).toContain('\n\n### Reply');
    expect(markdown).not.toMatch(/\n{3,}/);
  });
});
