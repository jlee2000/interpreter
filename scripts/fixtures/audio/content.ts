// What the audio fixtures say. All text is invented; no personal names.
//
// `text` is what a correct transcript should read. `speak`, when present, is what
// the synthesiser receives instead, to force the right reading of a numeral or a
// kanji with several readings; it is itself a correct transcript, so the generator
// adds it to the accepted list. `acceptedTranscripts` lists other correct spellings
// that differ from `text` by more than punctuation and whitespace.

import type { FixtureLanguage } from '../../../tests/lib/types';

export interface Line {
  language: FixtureLanguage;
  text: string;
  speak?: string;
  acceptedTranscripts?: string[];
  referenceTranslation: string;
}

export interface UtteranceSpec extends Line {
  category: string;
}

/** `alt` picks the second voice for that language, where one is installed. */
export type VoiceRole = 'main' | 'alt';

export interface DialogueSpec {
  id: string;
  category: string;
  voices: Record<FixtureLanguage, VoiceRole>;
  turns: Line[];
}

export interface NoiseSpec {
  id: string;
  /** Id of the utterance whose clean speech is reused. */
  sourceId: string;
  snrDb: number;
  seed: number;
}

/** Categories every language must cover. */
export const REQUIRED_CATEGORIES = [
  'greeting',
  'question',
  'numbers-price',
  'date-time',
  'place-name',
  'long',
  'casual',
  'polite',
  'interjection',
] as const;

const ja = (u: Omit<UtteranceSpec, 'language'>): UtteranceSpec => ({ language: 'ja', ...u });
const en = (u: Omit<UtteranceSpec, 'language'>): UtteranceSpec => ({ language: 'en', ...u });

export const UTTERANCES: UtteranceSpec[] = [
  // ---------- Japanese ----------
  ja({
    category: 'greeting',
    text: 'おはようございます。はじめまして、今日はよろしくお願いします。',
    // 今日は could be read as こんにちは; spell the reading out.
    speak: 'おはようございます。はじめまして、きょうはよろしくお願いします。',
    acceptedTranscripts: ['おはようございます。初めまして、今日はよろしくお願いします。'],
    referenceTranslation: 'Good morning. Nice to meet you, and thank you in advance for today.',
  }),
  ja({
    category: 'question',
    text: '日本に来るのは今回が初めてですか？',
    acceptedTranscripts: ['日本に来るのは今回がはじめてですか？'],
    referenceTranslation: 'Is this your first time coming to Japan?',
  }),
  ja({
    category: 'numbers-price',
    text: 'チケットは大人2枚で3,400円、子ども1枚で800円、合計4,200円になります。',
    speak: 'チケットは、おとな2枚で3400円、こども1枚で800円、合計4200円になります。',
    acceptedTranscripts: [
      'チケットは大人二枚で三千四百円、子ども一枚で八百円、合計四千二百円になります。',
      'チケットは大人2枚で3,400円、子供1枚で800円、合計4,200円になります。',
      'チケットは大人二枚で三千四百円、子供一枚で八百円、合計四千二百円になります。',
    ],
    referenceTranslation:
      "Two adult tickets come to 3,400 yen and one child ticket is 800 yen, so that's 4,200 yen in total.",
  }),
  ja({
    category: 'date-time',
    text: '予約は12月24日の木曜日、夜7時半からでお願いします。',
    acceptedTranscripts: ['予約は十二月二十四日の木曜日、夜七時半からでお願いします。'],
    referenceTranslation:
      "I'd like to book for Thursday, December 24th, starting at 7:30 in the evening, please.",
  }),
  ja({
    category: 'place-name',
    text: '東京駅から新幹線に乗って、京都と大阪を回る予定です。',
    acceptedTranscripts: ['東京駅から新幹線に乗って、京都と大阪をまわる予定です。'],
    referenceTranslation:
      "We're planning to take the bullet train from Tokyo Station and travel around Kyoto and Osaka.",
  }),
  ja({
    category: 'long',
    text:
      '明日は朝8時ごろにホテルを出て、まず駅の近くのカフェで朝ごはんを食べてから、' +
      '電車で鎌倉まで行って、大仏とお寺をいくつか見て回って、お昼は海の近くのお店でしらす丼を食べて、' +
      '夕方6時までには東京に戻ってきたいと思っているんですが、このスケジュールだと少しきついでしょうか。',
    acceptedTranscripts: [
      '明日は朝八時ごろにホテルを出て、まず駅の近くのカフェで朝ご飯を食べてから、' +
        '電車で鎌倉まで行って、大仏とお寺をいくつか見て回って、お昼は海の近くのお店でしらす丼を食べて、' +
        '夕方六時までには東京に戻ってきたいと思っているんですが、このスケジュールだと少しきついでしょうか。',
    ],
    referenceTranslation:
      'Tomorrow I want to leave the hotel around 8 in the morning, have breakfast at a cafe near the ' +
      'station first, then take the train to Kamakura, see the Great Buddha and a few temples, have a ' +
      'whitebait rice bowl for lunch at a place near the sea, and be back in Tokyo by 6 in the evening. ' +
      'Do you think that schedule is a bit too tight?',
  }),
  ja({
    category: 'casual',
    text: 'ねえ、今日めっちゃ暑くない？アイスでも食べに行こうよ。',
    acceptedTranscripts: ['ねぇ、今日めっちゃ暑くない？アイスでも食べに行こうよ。'],
    referenceTranslation: "Hey, isn't it super hot today? Let's go get some ice cream or something.",
  }),
  ja({
    category: 'polite',
    text: '恐れ入りますが、こちらの用紙にお名前とご連絡先をご記入いただけますでしょうか。',
    acceptedTranscripts: ['おそれいりますが、こちらの用紙にお名前とご連絡先をご記入いただけますでしょうか。'],
    referenceTranslation:
      "I'm sorry to trouble you, but could you please write your name and contact details on this form?",
  }),
  ja({
    category: 'interjection',
    text: 'なるほど。',
    acceptedTranscripts: ['成程', 'ナルホド'],
    referenceTranslation: 'I see.',
  }),
  ja({
    category: 'restaurant',
    text: 'すみません、注文いいですか？唐揚げ定食を一つと、ビールを二つお願いします。',
    speak: 'すみません、注文いいですか？唐揚げ定食をひとつと、ビールをふたつお願いします。',
    acceptedTranscripts: [
      'すみません、注文いいですか？唐揚げ定食を1つと、ビールを2つお願いします。',
      'すみません、注文いいですか？から揚げ定食を一つと、ビールを二つお願いします。',
    ],
    referenceTranslation: 'Excuse me, can I order? One fried chicken set meal and two beers, please.',
  }),
  ja({
    category: 'directions',
    text: 'すみません、駅に行きたいんですが、この道をまっすぐ行けばいいですか？',
    acceptedTranscripts: ['すみません、駅に行きたいんですが、この道を真っ直ぐ行けばいいですか？'],
    referenceTranslation:
      "Excuse me, I'm trying to get to the station. Do I just go straight down this road?",
  }),
  ja({
    category: 'shopping',
    text: 'このシャツのMサイズはありますか？できれば青がいいんですけど。',
    acceptedTranscripts: ['このシャツのエムサイズはありますか？できれば青がいいんですけど。'],
    referenceTranslation: 'Do you have this shirt in a medium? Blue would be best, if you have it.',
  }),
  ja({
    category: 'plans',
    text: '今度の土曜日、もし時間があったら一緒に映画を見に行きませんか？',
    acceptedTranscripts: ['今度の土曜日、もし時間があったら一緒に映画を観に行きませんか？'],
    referenceTranslation: 'If you have time this Saturday, would you like to go see a movie together?',
  }),
  ja({
    category: 'small-talk',
    text: '最近ずっと雨が続いていますね。週末は晴れるといいんですけど。',
    referenceTranslation:
      "It's been raining nonstop lately, hasn't it? I hope it clears up for the weekend.",
  }),
  ja({
    category: 'apology',
    text: '遅くなってしまって本当にすみません。電車が事故で止まってしまって。',
    referenceTranslation:
      "I'm really sorry I'm late. The train was stopped because of an accident.",
  }),
  ja({
    category: 'thanks',
    text: '今日はいろいろ案内してくださって、本当にありがとうございました。',
    speak: 'きょうはいろいろ案内してくださって、本当にありがとうございました。',
    acceptedTranscripts: ['今日は色々案内してくださって、本当にありがとうございました。'],
    referenceTranslation: 'Thank you so much for showing me around today.',
  }),

  // ---------- English ----------
  en({
    category: 'greeting',
    text: "Hi there, it's really nice to meet you. Welcome to Tokyo!",
    referenceTranslation: 'こんにちは、お会いできて本当にうれしいです。東京へようこそ！',
  }),
  en({
    category: 'question',
    text: 'How long have you been living in Tokyo?',
    referenceTranslation: '東京にはどのくらい住んでいるんですか？',
  }),
  en({
    category: 'numbers-price',
    text: 'The room is 18,500 yen per night, and breakfast is another 1,200 yen per person.',
    speak:
      'The room is eighteen thousand five hundred yen per night, ' +
      'and breakfast is another twelve hundred yen per person.',
    acceptedTranscripts: ['The room is ¥18,500 per night, and breakfast is another ¥1,200 per person.'],
    referenceTranslation: 'お部屋は1泊18,500円で、朝食は別途1人1,200円です。',
  }),
  en({
    category: 'date-time',
    text:
      "Our flight leaves on Friday, January 8th at 7:45 in the morning, so let's meet at the airport by 5:30.",
    speak:
      'Our flight leaves on Friday, January eighth, at seven forty-five in the morning, ' +
      "so let's meet at the airport by five thirty.",
    acceptedTranscripts: [
      "Our flight leaves on Friday, January 8 at 7:45 in the morning, so let's meet at the airport by 5:30.",
    ],
    referenceTranslation:
      '私たちの便は1月8日の金曜日の朝7時45分に出発するので、5時半までに空港で待ち合わせましょう。',
  }),
  en({
    category: 'place-name',
    text:
      "We're staying near Shinjuku Station, but we want to spend a day in Kyoto " +
      'and maybe see Mount Fuji on the way.',
    acceptedTranscripts: [
      "We're staying near Shinjuku Station, but we want to spend a day in Kyoto " +
        'and maybe see Mt. Fuji on the way.',
    ],
    referenceTranslation:
      '新宿駅の近くに泊まっているんですが、京都で1日過ごしたいし、途中で富士山も見られたらいいなと思っています。',
  }),
  en({
    category: 'long',
    text:
      'When you get off the train at Kyoto Station, take the central exit, walk past the big bookstore on ' +
      'your left, and go down the escalator to the bus terminal, where you want the bus heading toward the ' +
      'zoo, and if it looks too crowded, just wait for the next one, because they come every ten minutes or ' +
      'so and the ride itself only takes about twenty minutes, so you should still get there well before ' +
      'the gates close.',
    acceptedTranscripts: [
      'When you get off the train at Kyoto Station, take the central exit, walk past the big bookstore on ' +
        'your left, and go down the escalator to the bus terminal, where you want the bus heading toward the ' +
        'zoo, and if it looks too crowded, just wait for the next one, because they come every 10 minutes or ' +
        'so and the ride itself only takes about 20 minutes, so you should still get there well before ' +
        'the gates close.',
    ],
    referenceTranslation:
      '京都駅で電車を降りたら中央口から出て、左手にある大きな本屋さんの前を通り過ぎ、' +
      'エスカレーターでバスターミナルまで下りてください。' +
      '動物園方面行きのバスに乗ればいいんですが、混んでいるようなら次のバスを待てば大丈夫です。' +
      '10分おきくらいに来ますし、乗っている時間も20分ほどなので、閉園よりずっと前に着けるはずです。',
  }),
  en({
    category: 'casual',
    text: "Dude, I'm starving. Wanna grab some ramen after this?",
    acceptedTranscripts: ["Dude, I'm starving. Want to grab some ramen after this?"],
    referenceTranslation: 'ねえ、めっちゃお腹すいた。このあとラーメン食べに行かない？',
  }),
  en({
    category: 'polite',
    text: "Excuse me, I'm sorry to bother you, but would you mind taking a picture of us?",
    referenceTranslation:
      'すみません、お手数をおかけして申し訳ないのですが、私たちの写真を撮っていただけませんか？',
  }),
  en({
    category: 'interjection',
    text: 'Awesome!',
    referenceTranslation: '最高！',
  }),
  en({
    category: 'restaurant',
    text: 'Could we get a table for two? And do you have an English menu?',
    acceptedTranscripts: ['Could we get a table for 2? And do you have an English menu?'],
    referenceTranslation: '2人なんですが、席はありますか？それと、英語のメニューはありますか？',
  }),
  en({
    category: 'directions',
    text: 'Excuse me, which way is the subway? Do I turn left at the next corner?',
    referenceTranslation: 'すみません、地下鉄はどちらですか？次の角を左に曲がればいいですか？',
  }),
  en({
    category: 'shopping',
    text: 'Do you have this jacket in a medium? And is it okay if I try it on?',
    referenceTranslation: 'このジャケットのMサイズはありますか？それと、試着してもいいですか？',
  }),
  en({
    category: 'plans',
    text: 'Are you free this Saturday? I was thinking we could get dinner around 7 p.m. and then see a movie.',
    acceptedTranscripts: [
      'Are you free this Saturday? I was thinking we could get dinner around seven p.m. and then see a movie.',
    ],
    referenceTranslation:
      '今週の土曜日って空いてる？夜7時ごろに晩ごはんを食べて、そのあと映画でも見ようかなと思ってたんだけど。',
  }),
  en({
    category: 'small-talk',
    text: "It's been so cold this week. I can't believe the year is almost over already.",
    referenceTranslation: '今週はすごく寒いですね。もう年末だなんて信じられません。',
  }),
  en({
    category: 'apology',
    text: "I'm so sorry I'm late. My train was delayed for almost half an hour.",
    referenceTranslation: '遅れてしまって本当にすみません。電車が30分近く遅れてしまって。',
  }),
  en({
    category: 'thanks',
    text: 'Thank you so much for showing us around today. We had a really great time.',
    referenceTranslation: '今日は案内してくださって本当にありがとうございました。すごく楽しかったです。',
  }),
];

export const DIALOGUES: DialogueSpec[] = [
  {
    id: 'dialogue-1',
    category: 'restaurant',
    voices: { ja: 'main', en: 'main' },
    turns: [
      {
        language: 'ja',
        text: 'いらっしゃいませ。何名様ですか？',
        speak: 'いらっしゃいませ。なんめいさまですか？',
        referenceTranslation: 'Welcome. How many are in your party?',
      },
      {
        language: 'en',
        text: 'Just the two of us. Do you have a table by the window?',
        acceptedTranscripts: ['Just the 2 of us. Do you have a table by the window?'],
        referenceTranslation: '2人です。窓際の席はありますか？',
      },
      {
        language: 'ja',
        text: 'はい、ございます。こちらへどうぞ。英語のメニューもありますので、お持ちしますね。',
        referenceTranslation:
          "Yes, we do. Right this way, please. We have an English menu too, so I'll bring you one.",
      },
      {
        language: 'en',
        text: 'Perfect, thank you. Could we also get some water, please?',
        referenceTranslation: 'よかった、ありがとうございます。お水もいただけますか？',
      },
      {
        language: 'ja',
        text: 'かしこまりました。すぐにお持ちします。',
        referenceTranslation: "Certainly. I'll bring it right away.",
      },
    ],
  },
  {
    id: 'dialogue-2',
    category: 'directions',
    voices: { ja: 'main', en: 'main' },
    turns: [
      {
        language: 'en',
        text: 'Excuse me, do you know how to get to Shibuya Station from here?',
        referenceTranslation: 'すみません、ここから渋谷駅までの行き方をご存じですか？',
      },
      {
        language: 'ja',
        text: '渋谷駅ですね。この道をまっすぐ行って、二つ目の信号を右に曲がってください。',
        speak: '渋谷駅ですね。この道をまっすぐ行って、ふたつめの信号を右に曲がってください。',
        acceptedTranscripts: [
          '渋谷駅ですね。この道をまっすぐ行って、2つ目の信号を右に曲がってください。',
          '渋谷駅ですね。この道を真っ直ぐ行って、二つ目の信号を右に曲がってください。',
        ],
        referenceTranslation:
          'Shibuya Station? Go straight down this road and turn right at the second traffic light.',
      },
      {
        language: 'en',
        text: 'Is it far? Can I walk there?',
        referenceTranslation: '遠いですか？歩いて行けますか？',
      },
      {
        language: 'ja',
        text: '歩いて10分くらいなので、大丈夫だと思いますよ。',
        speak: '歩いてじゅっぷんくらいなので、大丈夫だと思いますよ。',
        acceptedTranscripts: ['歩いて十分くらいなので、大丈夫だと思いますよ。'],
        referenceTranslation: "It's about a ten-minute walk, so I think you'll be fine.",
      },
      {
        language: 'en',
        text: 'Great, thank you so much for your help.',
        referenceTranslation: '助かりました。本当にありがとうございます。',
      },
      {
        language: 'ja',
        text: 'いえいえ、お気をつけて。',
        referenceTranslation: 'Not at all. Take care.',
      },
    ],
  },
  {
    id: 'dialogue-3',
    category: 'making-plans',
    voices: { ja: 'main', en: 'alt' },
    turns: [
      {
        language: 'ja',
        text: 'ねえ、週末って何か予定ある？',
        referenceTranslation: 'Hey, do you have any plans this weekend?',
      },
      {
        language: 'en',
        text: 'Not really. I was just going to stay home and clean. Why?',
        referenceTranslation: '特にないよ。家で掃除でもしようかと思ってた。なんで？',
      },
      {
        language: 'ja',
        text: '友達とバーベキューするんだけど、一緒に来ない？',
        referenceTranslation: "I'm having a barbecue with some friends. Do you want to come along?",
      },
      {
        language: 'en',
        text: 'That sounds fun! What time should I come, and should I bring anything?',
        referenceTranslation: '楽しそう！何時に行けばいい？何か持っていったほうがいい？',
      },
      {
        language: 'ja',
        text: 'お昼の12時ごろに来てくれればいいよ。飲み物だけ持ってきて。',
        acceptedTranscripts: ['お昼の十二時ごろに来てくれればいいよ。飲み物だけ持ってきて。'],
        referenceTranslation: 'Just come around 12 noon. Only bring something to drink.',
      },
      {
        language: 'en',
        text: "Okay, I'll bring some drinks. See you on Saturday!",
        referenceTranslation: 'わかった、飲み物を持っていくね。じゃあ土曜日に！',
      },
    ],
  },
];

export const NOISE: NoiseSpec[] = [
  { id: 'noise-ja', sourceId: 'ja-directions', snrDb: 18, seed: 0x5eed0001 },
  { id: 'noise-en', sourceId: 'en-directions', snrDb: 18, seed: 0x5eed0002 },
];

export const ROOM_TONE = { id: 'silence-room', seconds: 10, levelDb: -60, seed: 0x5eed0003 };
export const DIGITAL_SILENCE = { id: 'silence', seconds: 10 };
