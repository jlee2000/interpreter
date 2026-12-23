// Invented chat conversations for the screenshot fixtures (AT-2).
// No personal names anywhere: contact labels are neutral words.
// Timestamps and date separators are layout decoration, never messages.

export type Side = 'them' | 'me';
export type Scheme = 'blue' | 'teal' | 'violet';
export type TimestampStyle = 'none' | 'beside' | 'separators';

export interface MessageItem {
  kind: 'message';
  side: Side;
  text: string;
  referenceEnglish: string;
  /** Small time shown beside the bubble when the layout uses `beside` timestamps. */
  time?: string;
}

export interface SeparatorItem {
  kind: 'separator';
  label: string;
}

export type ChatItem = MessageItem | SeparatorItem;

export interface ScreenSpec {
  id: string;
  theme: 'light' | 'dark';
  scheme: Scheme;
  avatars: boolean;
  timestamps: TimestampStyle;
  /** Emoji-only messages drawn large without a bubble background. */
  bigEmoji: boolean;
  /** Messages start at the top of the list or sit against the input bar. */
  anchor: 'top' | 'bottom';
  /** Neutral contact label in the top bar. */
  label: string;
  statusTime: string;
  placeholder: string;
  fontSize: number;
  /** Content features that cannot be derived from the text automatically. */
  features: string[];
  items: ChatItem[];
}

const them = (text: string, referenceEnglish: string, time?: string): MessageItem => ({
  kind: 'message',
  side: 'them',
  text,
  referenceEnglish,
  ...(time ? { time } : {}),
});

const me = (text: string, referenceEnglish: string, time?: string): MessageItem => ({
  kind: 'message',
  side: 'me',
  text,
  referenceEnglish,
  ...(time ? { time } : {}),
});

const sep = (label: string): SeparatorItem => ({ kind: 'separator', label });

export const SCREENS: ScreenSpec[] = [
  {
    id: 'light-01-dinner-plans',
    theme: 'light',
    scheme: 'blue',
    avatars: false,
    timestamps: 'separators',
    bigEmoji: true,
    anchor: 'bottom',
    label: 'Chat',
    statusTime: '18:24',
    placeholder: 'Message',
    fontSize: 17,
    features: ['casual', 'particles', 'time'],
    items: [
      sep('今日 18:02'),
      them('今週の金曜ってひま？', 'Are you free this Friday?'),
      them(
        '駅前に新しいラーメン屋できたらしいよ🍜',
        'Apparently a new ramen place opened in front of the station 🍜',
      ),
      me('まじで！行きたい', 'Seriously? I want to go!'),
      me('何時にする？', 'What time should we go?'),
      sep('18:20'),
      them('7時半とかどうかな？', 'How about 7:30 or so?'),
      me('いいね、じゃあ改札前で集合ね', "Sounds good, let's meet in front of the ticket gates then."),
      them('👍👍', '👍👍 (thumbs up: OK!)'),
    ],
  },
  {
    id: 'dark-02-running-late',
    theme: 'dark',
    scheme: 'teal',
    avatars: true,
    timestamps: 'beside',
    bigEmoji: false,
    anchor: 'top',
    label: 'Friend',
    statusTime: '19:08',
    placeholder: 'Aa',
    fontSize: 16,
    features: ['casual', 'particles', 'numbers', 'time'],
    items: [
      me(
        'ごめん、電車が遅れてて10分くらい遅れそう🙏',
        "Sorry, my train is delayed, so I'll probably be about 10 minutes late 🙏",
        '18:51',
      ),
      them('了解！', 'Got it!'),
      them('先にお店入っとくね', "I'll go into the restaurant first.", '18:52'),
      them('窓側の席にいるよ', "I'm at a table by the window.", '18:52'),
      me('ありがとう！今やっと乗り換えた', 'Thanks! I finally just changed trains.', '19:01'),
      me('あと2駅', 'Two more stops.', '19:01'),
      them('急がなくていいからね〜😊', "There's no need to rush 😊", '19:02'),
    ],
  },
  {
    id: 'light-03-shift-swap-polite',
    theme: 'light',
    scheme: 'violet',
    avatars: true,
    timestamps: 'separators',
    bigEmoji: false,
    anchor: 'top',
    label: 'Work',
    statusTime: '10:15',
    placeholder: 'Message',
    fontSize: 16,
    features: ['polite', 'numbers', 'date', 'time'],
    items: [
      sep('12月22日(火)'),
      them(
        'お疲れさまです。来週のシフトについてご相談があります。',
        "Thank you for your hard work. I'd like to ask you about next week's shifts.",
      ),
      them(
        '大変申し訳ないのですが、12月26日(土)の午後のシフトの日に急な用事が入ってしまい、どうしても出勤できなくなりました。もし可能でしたら、代わりに入っていただけないでしょうか。',
        "I'm terribly sorry, but something urgent has come up on the day of my afternoon shift on Saturday, December 26, and I won't be able to come in no matter what. If at all possible, could you cover the shift for me?",
      ),
      me(
        'お疲れさまです。26日の午後なら大丈夫です！',
        'Thank you for your hard work. The afternoon of the 26th is fine for me!',
      ),
      me('何時から何時までですか？', 'From what time until what time is it?'),
      them(
        '13:00〜18:00です。\n休憩は1時間です。\n本当に助かります、ありがとうございます！',
        "It's from 1:00 to 6:00 p.m.\nThe break is one hour.\nThat really helps, thank you so much!",
      ),
      me(
        '承知しました。店長には私から伝えておきますね。',
        "Understood. I'll let the store manager know myself.",
      ),
    ],
  },
  {
    id: 'dark-04-kyoto-english-me',
    theme: 'dark',
    scheme: 'blue',
    avatars: false,
    timestamps: 'none',
    bigEmoji: false,
    anchor: 'bottom',
    label: 'Travel',
    statusTime: '11:42',
    placeholder: 'Message',
    fontSize: 17,
    features: ['casual', 'particles', 'place-name', 'numbers', 'price'],
    items: [
      them('京都に着いたら連絡してね！', 'Let me know when you get to Kyoto!'),
      me('Just arrived at Kyoto Station!', 'Just arrived at Kyoto Station!'),
      them('おつかれ！今日はどこ行く予定？', 'Nice, you made it! Where are you planning to go today?'),
      me(
        'Thinking about Fushimi Inari. Is it crowded in the afternoon?',
        'Thinking about Fushimi Inari. Is it crowded in the afternoon?',
      ),
      them(
        '午後はけっこう混むよ。朝早めに行くのがおすすめ',
        'It gets pretty crowded in the afternoon. I recommend going early in the morning.',
      ),
      them(
        '京都駅から奈良線で2駅だよ、片道150円くらい',
        "It's two stops from Kyoto Station on the Nara Line, about 150 yen one way.",
      ),
      me('Perfect, thank you! 🙏', 'Perfect, thank you! 🙏'),
    ],
  },
  {
    id: 'light-05-pancakes-slang',
    theme: 'light',
    scheme: 'teal',
    avatars: true,
    timestamps: 'none',
    bigEmoji: true,
    anchor: 'top',
    label: 'Club',
    statusTime: '21:37',
    placeholder: 'Aa',
    fontSize: 16,
    features: ['casual', 'slang', 'particles'],
    items: [
      them(
        '昨日のカフェのパンケーキ、マジでうまかったっす🥞✨',
        'The pancakes at that café yesterday were seriously good 🥞✨',
      ),
      me('でしょ？あそこ当たりじゃん', 'Right? That place is a real find.'),
      them('次はチーズケーキ食べたいっす', 'Next time I want to try the cheesecake.'),
      them('😋😋😋', '😋😋😋 (yum!)'),
      me('じゃあ来週また行こうよ', "Then let's go again next week."),
      them('ぜひ！楽しみにしてるっす！', "Definitely! I'm looking forward to it!"),
    ],
  },
  {
    id: 'dark-06-trip-plan-long',
    theme: 'dark',
    scheme: 'violet',
    avatars: false,
    timestamps: 'separators',
    bigEmoji: false,
    anchor: 'top',
    label: 'Group',
    statusTime: '22:10',
    placeholder: 'Message',
    fontSize: 16,
    features: ['casual', 'particles', 'place-name', 'numbers', 'time', 'price'],
    items: [
      sep('昨日'),
      them('来月の旅行の件、まとめておいたよ！', "I put together the plan for next month's trip!"),
      them(
        '1日目\n・10:00 東京駅集合\n・新幹線で名古屋へ\n・夜はひつまぶし',
        'Day 1\n- Meet at Tokyo Station at 10:00\n- Take the shinkansen to Nagoya\n- Hitsumabushi (grilled eel over rice) for dinner',
      ),
      sep('今日'),
      me('完璧！ありがとう', 'Perfect! Thank you.'),
      me('ホテル代っていくらだっけ？', 'How much was the hotel again?'),
      them(
        '1泊1人8,500円だよ。チェックインは15時からで、朝ごはん付き🍳',
        "It's 8,500 yen per person per night. Check-in is from 3 p.m., and breakfast is included 🍳",
      ),
      them(
        'あと、2日目の午前中は自由行動にしようと思ってるんだけど、行きたいところがあったら金曜までに教えてくれる？美術館とか水族館とか、まとめて予約しちゃいたいから、よろしくね！',
        "Also, I'm thinking of making the morning of day 2 free time, so if there's anywhere you want to go, could you tell me by Friday? Like a museum or the aquarium. I want to book everything at once, so thanks!",
      ),
    ],
  },
  {
    id: 'light-07-restaurant-booking',
    theme: 'light',
    scheme: 'blue',
    avatars: true,
    timestamps: 'beside',
    bigEmoji: false,
    anchor: 'top',
    label: 'Restaurant',
    statusTime: '14:03',
    placeholder: 'Message',
    fontSize: 16,
    features: ['polite', 'numbers', 'date', 'time', 'price'],
    items: [
      me(
        'こんにちは。12月30日の19時に4名で予約をお願いできますか？',
        'Hello. Could I make a reservation for 4 people at 7 p.m. on December 30?',
        '13:48',
      ),
      them(
        'お問い合わせありがとうございます。12月30日19時、4名様でご予約可能です。',
        'Thank you for your inquiry. A reservation for 4 people at 7 p.m. on December 30 is available.',
        '13:55',
      ),
      them(
        'コース料理は1名様5,800円（税込）からご用意しております。',
        'Course meals start from 5,800 yen per person (tax included).',
        '13:55',
      ),
      me('ありがとうございます。そのコースでお願いします。', "Thank you. I'd like that course, please.", '14:01'),
      them(
        'かしこまりました。当日はお気をつけてお越しくださいませ。',
        'Certainly. Please take care coming to see us on the day.',
        '14:02',
      ),
    ],
  },
  {
    id: 'dark-08-exam-slang',
    theme: 'dark',
    scheme: 'teal',
    avatars: false,
    timestamps: 'none',
    bigEmoji: true,
    anchor: 'bottom',
    label: 'Chat',
    statusTime: '23:51',
    placeholder: 'Aa',
    fontSize: 17,
    features: ['casual', 'slang', 'particles'],
    items: [
      them('明日のテスト範囲ガチで広すぎない？', "Isn't the material for tomorrow's test seriously way too much?"),
      me('それな', 'I know, right?'),
      me('まだ半分も終わってないんだけど😇', "I haven't even finished half of it yet 😇"),
      them('草', 'lol'),
      them('ワンチャン範囲変わるかもよ', 'There is a slim chance the test material might change, you know.'),
      me('それはない笑', "That's not happening lol"),
      them('だよね…がんばろ💪', "Yeah, I know... let's hang in there 💪"),
      me('💪', '💪 (you too!)'),
    ],
  },
  {
    id: 'light-09-parcel-neighbour',
    theme: 'light',
    scheme: 'violet',
    avatars: false,
    timestamps: 'beside',
    bigEmoji: false,
    anchor: 'top',
    label: 'Neighbour',
    statusTime: '20:16',
    placeholder: 'Message',
    fontSize: 17,
    features: ['polite', 'numbers', 'time'],
    items: [
      them(
        'こんばんは。\n先ほどお荷物をお預かりしました。\n明日の朝お届けしますね。',
        "Good evening.\nI took in a package for you a little while ago.\nI'll bring it over tomorrow morning.",
        '19:58',
      ),
      me('わざわざすみません！ありがとうございます🙇', 'Sorry for the trouble! Thank you so much 🙇', '20:10'),
      them('いえいえ、お互いさまですから。', "Not at all, we're all in this together.", '20:12'),
      me(
        '明日は8時ごろ家を出るので、それより前でも大丈夫です。',
        "I'm leaving home around 8 tomorrow, so any time before then is fine.",
        '20:14',
      ),
      them('わかりました。7時半ごろ伺いますね。', "Understood. I'll come by around 7:30.", '20:15'),
    ],
  },
  {
    id: 'dark-10-meeting-docs-polite',
    theme: 'dark',
    scheme: 'blue',
    avatars: true,
    timestamps: 'separators',
    bigEmoji: false,
    anchor: 'top',
    label: 'Team',
    statusTime: '08:47',
    placeholder: 'Message',
    fontSize: 16,
    features: ['polite', 'numbers', 'time'],
    items: [
      sep('昨日 21:30'),
      them(
        '明日の会議の資料、共有フォルダにアップしました。',
        "I uploaded the materials for tomorrow's meeting to the shared folder.",
      ),
      sep('今日 08:31'),
      me('ありがとうございます。確認しました！', "Thank you. I've checked them!"),
      me(
        '3ページ目のグラフ、数字が少しずれているようなので、直しておきますね。',
        "The numbers in the chart on page 3 seem to be slightly off, so I'll fix them.",
      ),
      them(
        '助かります！実は昨日の夜バタバタしていて最終チェックができていなかったので、ほかにも気になるところがあれば遠慮なく直してもらえるとありがたいです。よろしくお願いします🙏',
        "That's a big help! Actually, things were hectic last night and I didn't get to do a final check, so if you notice anything else, I'd appreciate it if you'd feel free to fix it. Thanks in advance 🙏",
      ),
      me('了解です。10時までに終わらせます👍', "Got it. I'll have it done by 10 👍"),
    ],
  },
  {
    id: 'light-11-yokohama-weekend',
    theme: 'light',
    scheme: 'teal',
    avatars: false,
    timestamps: 'beside',
    bigEmoji: true,
    anchor: 'bottom',
    label: 'Weekend',
    statusTime: '12:30',
    placeholder: 'Aa',
    fontSize: 16,
    features: ['casual', 'particles', 'place-name', 'numbers', 'time'],
    items: [
      them('土曜日って横浜だったよね？', 'Saturday was Yokohama, right?', '12:21'),
      me(
        'そうそう、中華街でお昼食べようって話だったじゃん',
        "Yeah, we said we'd have lunch in Chinatown, remember?",
        '12:22',
      ),
      them('何時集合だっけ？', 'What time were we meeting again?', '12:24'),
      me('11時に石川町駅の改札！', '11 at the Ishikawacho Station ticket gates!', '12:25'),
      them(
        'おけ！寒いらしいからあったかくして来てね⛄',
        'OK! Apparently it is going to be cold, so dress warmly ⛄',
        '12:27',
      ),
      me('🙆‍♀️', '🙆‍♀️ (OK!)', '12:27'),
      them('あ、雨降ったら屋内のとこにしよ', "Oh, if it rains, let's go somewhere indoors.", '12:29'),
    ],
  },
  {
    id: 'dark-12-gym-short',
    theme: 'dark',
    scheme: 'violet',
    avatars: true,
    timestamps: 'none',
    bigEmoji: true,
    anchor: 'bottom',
    label: 'Gym',
    statusTime: '07:15',
    placeholder: 'Message',
    fontSize: 17,
    features: ['casual', 'particles', 'numbers', 'time'],
    items: [
      them('おはよ', 'Morning.'),
      them('今日ジム行く？', 'Are you going to the gym today?'),
      me('行く行く', "Yeah, I'm going."),
      me('仕事終わりだから19時くらいかな', "It'll be after work, so around 7 p.m., I think."),
      them('おっけー', 'Okay.'),
      them('じゃあ19時に入口で', "Then let's meet at the entrance at 7 p.m."),
      me('了解〜', 'Got it.'),
      them('プロテイン忘れないでね笑', "Don't forget your protein lol"),
      me('😂', '😂 (laughing)'),
    ],
  },
];
