import type { HistorySession } from '../../../src/contracts';

/** Local-time epoch milliseconds, so formatted dates do not depend on the machine's time zone. */
export const at = (day: number, hour: number, minute: number, second = 0) =>
  new Date(2026, 11, day, hour, minute, second).getTime();

/** Fictional sample sessions, one of each shape. */
export function conversationSession(overrides: Partial<HistorySession> = {}): HistorySession {
  return {
    id: 'conv-1',
    kind: 'conversation',
    startedAt: at(22, 21, 30),
    updatedAt: at(22, 21, 34),
    partnerLanguage: 'ja',
    title: 'Where is the station?',
    mode: 'two-way',
    engine: 'live',
    entries: [
      {
        type: 'row',
        row: {
          id: 'r1',
          at: at(22, 21, 30, 5),
          sourceLanguage: 'en',
          targetLanguage: 'ja',
          original: 'Where is the station?',
          translation: '駅はどこですか？',
          reading: 'Eki wa doko desu ka?',
          final: true,
        },
      },
      {
        type: 'row',
        row: {
          id: 'r2',
          at: at(22, 21, 30, 12),
          sourceLanguage: 'ja',
          targetLanguage: 'en',
          original: 'まっすぐ行って、\n右です。',
          translation: 'Go straight,\nthen it is on the right.',
          final: true,
        },
      },
    ],
    ...overrides,
  };
}

export function textSession(overrides: Partial<HistorySession> = {}): HistorySession {
  return {
    id: 'text-1',
    kind: 'text',
    startedAt: at(21, 9, 5),
    updatedAt: at(21, 9, 8),
    partnerLanguage: 'ja',
    title: '明日の予定どう？',
    entries: [
      {
        type: 'read',
        input: 'screenshots',
        result: {
          gist: 'A friend asks about plans for tomorrow.',
          messages: [
            { speaker: 'them', original: '明日の予定どう？', english: 'How are your plans for tomorrow?' },
            {
              speaker: 'them',
              original: 'ひまなら遊ぼうよ',
              english: "If you're free, let's hang out",
              note: 'Casual and friendly.',
            },
            { speaker: 'me', original: 'Sounds good', english: 'Sounds good' },
          ],
        },
      },
      {
        type: 'reply',
        english: 'Sure, I am free after noon.',
        reply: 'いいよ、お昼から空いてるよ。',
        register: 'casual',
        reading: 'Ii yo, ohiru kara aiteru yo.',
        backTranslation: "Sure, I'm free from noon.",
      },
    ],
    ...overrides,
  };
}
