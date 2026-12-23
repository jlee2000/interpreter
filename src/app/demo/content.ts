import type { GlossItem, LanguageCode, ReadResult } from '../../contracts';

/**
 * Canned, invented content for demo mode (`?demo=1`). No real people, places of business or chats.
 * Content is keyed by partner language code; a language without its own set falls back to the first.
 */

/** One line of a scripted conversation: who said it, and the same line in both languages. */
export interface DemoLine {
  speaker: 'home' | 'partner';
  home: string;
  partner: string;
}

export interface DemoContent {
  /** A two-way exchange that alternates speakers. */
  dialogue: DemoLine[];
  /** Announcements for Listen mode: partner language only. */
  announcements: DemoLine[];
  read: ReadResult;
  reply: {
    english: string;
    byRegister: { casual: string; polite: string; formal: string };
    alternatives: string[];
    backTranslation: string;
  };
  explain: { text: string; items: GlossItem[] };
  /** Romanised readings of every partner-language string above. */
  readings: Record<string, string>;
  /** Reading returned for text the demo has never seen. */
  fallbackReading: string;
}

const JA: DemoContent = {
  dialogue: [
    { speaker: 'home', home: 'Excuse me, is there a pharmacy near here?', partner: 'すみません、この近くに薬局はありますか？' },
    {
      speaker: 'partner',
      home: 'Yes, go straight down this street and turn right at the second corner.',
      partner: 'はい、この道をまっすぐ行って、二つ目の角を右です。',
    },
    { speaker: 'home', home: 'Thank you. Is it open late?', partner: 'ありがとうございます。遅くまで開いていますか？' },
    { speaker: 'partner', home: 'It is open until nine tonight.', partner: '今日は夜九時までやっていますよ。' },
    { speaker: 'home', home: 'Great, that really helps.', partner: 'よかったです、本当に助かります。' },
    { speaker: 'partner', home: "You're welcome. Take care.", partner: 'どういたしまして。お大事に。' },
  ],
  announcements: [
    {
      speaker: 'partner',
      home: 'A rapid train will soon arrive at platform 2.',
      partner: 'まもなく、2番線に快速列車が参ります。',
    },
    {
      speaker: 'partner',
      home: 'For your safety, please stand behind the yellow line.',
      partner: '危ないですから、黄色い線の内側までお下がりください。',
    },
    { speaker: 'partner', home: 'This train stops at every station.', partner: 'この電車は、各駅に停車いたします。' },
    {
      speaker: 'partner',
      home: 'Please make sure you have not left anything behind.',
      partner: 'お忘れ物のないよう、ご注意ください。',
    },
  ],
  read: {
    gist: 'A friend is confirming lunch tomorrow and suggests meeting at 12:30 by the station ticket gates. You agreed and said you might be a little late, which they are fine with.',
    messages: [
      { speaker: 'them', original: '明日のランチ、まだ大丈夫？', english: 'Are we still on for lunch tomorrow?' },
      { speaker: 'me', original: 'うん、大丈夫だよ！何時がいい？', english: 'Yes, all good! What time works?' },
      { speaker: 'them', original: '12時半に駅の改札前でどう？', english: 'How about 12:30 in front of the station ticket gates?' },
      { speaker: 'me', original: '了解です。少し遅れるかも', english: 'Got it. I might be a little late.' },
      {
        speaker: 'them',
        original: '全然いいよ〜 気をつけてね',
        english: 'Totally fine~ Take care.',
        note: '全然いいよ is casual reassurance ("no problem at all"). The trailing 〜 softens it: friendly, not annoyed.',
      },
    ],
  },
  reply: {
    english: "Thanks, I'll be there at 12:30.",
    byRegister: {
      casual: 'ありがとう！12時半に行くね。',
      polite: 'ありがとうございます。12時半に行きますね。',
      formal: 'ありがとうございます。12時半に伺います。',
    },
    alternatives: ['ありがとうございます。12時半には着くようにします。', '了解です。では12時半に改札前で会いましょう。'],
    backTranslation: "Thank you. I'll go at 12:30.",
  },
  explain: {
    text: '全然いいよ〜 気をつけてね',
    items: [
      { surface: '全然', reading: 'zenzen', meaning: 'totally, at all', note: 'Casual intensifier; with a positive word it means "totally".' },
      { surface: 'いい', reading: 'ii', meaning: 'good, fine' },
      { surface: 'よ', reading: 'yo', meaning: 'sentence-final particle', note: 'Adds gentle assurance.' },
      { surface: '〜', meaning: 'drawn-out ending', note: 'Makes the tone soft and friendly.' },
      { surface: '気をつけて', reading: 'ki o tsukete', meaning: 'be careful, take care', note: 'Te-form used as a soft request.' },
      { surface: 'ね', reading: 'ne', meaning: 'sentence-final particle', note: 'Warm, seeks agreement.' },
    ],
  },
  readings: {
    'すみません、この近くに薬局はありますか？': 'Sumimasen, kono chikaku ni yakkyoku wa arimasu ka?',
    'はい、この道をまっすぐ行って、二つ目の角を右です。': 'Hai, kono michi o massugu itte, futatsume no kado o migi desu.',
    'ありがとうございます。遅くまで開いていますか？': 'Arigatō gozaimasu. Osoku made aite imasu ka?',
    '今日は夜九時までやっていますよ。': 'Kyō wa yoru kuji made yatte imasu yo.',
    'よかったです、本当に助かります。': 'Yokatta desu, hontō ni tasukarimasu.',
    'どういたしまして。お大事に。': 'Dō itashimashite. Odaiji ni.',
    'まもなく、2番線に快速列車が参ります。': 'Mamonaku, ni-bansen ni kaisoku ressha ga mairimasu.',
    '危ないですから、黄色い線の内側までお下がりください。': 'Abunai desu kara, kiiroi sen no uchigawa made osagari kudasai.',
    'この電車は、各駅に停車いたします。': 'Kono densha wa, kakueki ni teisha itashimasu.',
    'お忘れ物のないよう、ご注意ください。': 'Owasuremono no nai yō, go-chūi kudasai.',
    '明日のランチ、まだ大丈夫？': 'Ashita no ranchi, mada daijōbu?',
    'うん、大丈夫だよ！何時がいい？': 'Un, daijōbu da yo! Nanji ga ii?',
    '12時半に駅の改札前でどう？': 'Jūni-ji han ni eki no kaisatsu-mae de dō?',
    '了解です。少し遅れるかも': 'Ryōkai desu. Sukoshi okureru kamo',
    '全然いいよ〜 気をつけてね': 'Zenzen ii yo~ ki o tsukete ne',
    'ありがとう！12時半に行くね。': 'Arigatō! Jūni-ji han ni iku ne.',
    'ありがとうございます。12時半に行きますね。': 'Arigatō gozaimasu. Jūni-ji han ni ikimasu ne.',
    'ありがとうございます。12時半に伺います。': 'Arigatō gozaimasu. Jūni-ji han ni ukagaimasu.',
    'ありがとうございます。12時半には着くようにします。': 'Arigatō gozaimasu. Jūni-ji han ni wa tsuku yō ni shimasu.',
    '了解です。では12時半に改札前で会いましょう。': 'Ryōkai desu. Dewa jūni-ji han ni kaisatsu-mae de aimashō.',
  },
  fallbackReading: 'Kore wa demo no yomikata desu.',
};

const CONTENT: Record<LanguageCode, DemoContent> = { ja: JA };

export function demoContent(partner: LanguageCode): DemoContent {
  return CONTENT[partner] ?? JA;
}
