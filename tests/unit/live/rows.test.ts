import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ConversationRow } from '../../../src/contracts';
import { RowTracker } from '../../../src/live/rows';
import { loadRecording, replay } from '../../../scripts/live/recording';

const EXPERIMENTS = resolve(import.meta.dirname, '../../../docs/experiments');
const run = (name: string) => replay(loadRecording(resolve(EXPERIMENTS, name)), { home: 'en', partner: 'ja' });

describe('rows from recorded Live sessions', () => {
  it('E3: two sessions on one dialogue give one row per utterance, in order and direction', () => {
    const { rows } = run('live-e3.jsonl');
    expect(rows.map((row) => `${row.sourceLanguage}->${row.targetLanguage}`)).toEqual(['ja->en', 'en->ja', 'ja->en', 'en->ja']);
    expect(rows.every((row) => row.final)).toBe(true);
    // Own-language transcripts are ignored and the CJK spaces are gone.
    expect(rows[0]?.original).toBe('こんにちは。今日は天気がいいですね。駅まではどのくらいかかりますか?');
    expect(rows[0]?.translation).toBe('Hello. Today, the weather is nice, isn\'t it? How long does it take to get to the station?');
    expect(rows[1]?.original).toBe('Hello, nice to meet you. Where is the nearest train station?');
    expect(rows[1]?.translation).toBe('こんにちは、はじめまして。一番近い駅はどこですか?');
    expect(rows[2]?.original).toBe('このコーヒーは350円です。明日の午後3時に会いましょう。');
    expect(rows[3]?.translation).toBe('このコーヒーは3ドル50セントです。明日の午後3時に会いましょう。');
    // The en-target session's transcript of the English speech came late; the row is dated by
    // when either session first transcribed it, so it sorts before the third utterance.
    const at = rows.map((row) => row.at);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('E2: two sessions translating at once, interleaved, keep their rows apart', () => {
    const { rows } = run('live-e2.jsonl');
    const toEnglish = rows.filter((row) => row.targetLanguage === 'en');
    const toJapanese = rows.filter((row) => row.targetLanguage === 'ja');
    expect(toEnglish).toHaveLength(2);
    expect(toJapanese).toHaveLength(2);
    expect(toJapanese[0]?.original).toBe('Hello, nice to meet you. Where is the nearest train station?');
    expect(toJapanese[1]?.translation).toContain('3ドル50セント');
    expect(toEnglish[0]?.translation).toContain('How long does it take to get to the station?');
  });

  it('E1: speech already in the target language gives no rows', () => {
    expect(run('live-e1-run2.jsonl').rows).toEqual([]);
  });

  it('E4: silence gives no rows and no audio', () => {
    const { rows, audio } = run('live-e4.jsonl');
    expect(rows).toEqual([]);
    expect(audio).toEqual({});
  });

  it('keeps only translated audio with speech in it, tagged with its row', () => {
    const { rows, audio } = run('live-e3.jsonl');
    const ids = new Set(rows.map((row) => row.id));
    for (const [rowId, entry] of Object.entries(audio)) {
      expect(ids.has(rowId)).toBe(true);
      expect(entry.seconds).toBeGreaterThan(0.2);
    }
  });
});

describe('row rules', () => {
  function tracker() {
    const events: ConversationRow[] = [];
    const rows = new RowTracker({
      slots: [
        { target: 'ja', assumedSource: 'en', accepts: (l) => l === 'en' },
        { target: 'en', assumedSource: 'ja', accepts: (l) => l !== 'en' },
      ],
      onRow: (row) => events.push(row),
    });
    const latest = () => {
      const byId = new Map<string, ConversationRow>();
      for (const row of events) byId.set(row.id, row);
      return [...byId.values()];
    };
    return { rows, events, latest };
  }

  it('opens a row at the first text, stops taking speech after the quiet period, and is final after the tail window', () => {
    const { rows, events, latest } = tracker();
    rows.input('en', 'こんにちは 。', 'ja', 1000);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ original: 'こんにちは。', translation: '', final: false, sourceLanguage: 'ja', targetLanguage: 'en' });
    rows.output('en', 'Hello.', 1300);
    rows.tick(2700);
    rows.input('en', 'はい', 'ja', 2750); // before the quiet period: same row
    expect(latest()).toHaveLength(1);
    rows.tick(4300); // 1.5 s after the last text, translation complete: no more speech for this row
    rows.output('en', ' Yes.', 9000); // but its late translation tail still joins it
    expect(latest()[0]).toMatchObject({ original: 'こんにちは。はい', translation: 'Hello. Yes.', final: false });
    rows.tick(18_900);
    expect(latest()[0]?.final).toBe(false);
    rows.tick(19_000); // 10 s after the last text
    expect(latest()[0]?.final).toBe(true);
  });

  it('new speech after the quiet period starts a new row and finalizes the old one', () => {
    const { rows, latest } = tracker();
    rows.input('en', 'こんにちは 。', 'ja', 1000);
    rows.output('en', 'Hello.', 1300);
    rows.tick(3000);
    rows.input('en', '今日 は', 'ja', 6000);
    const all = latest();
    expect(all.map((row) => [row.original, row.final])).toEqual([
      ['こんにちは。', true],
      ['今日は', false],
    ]);
  });

  it('waits longer while the translation is behind its source', () => {
    const { rows, latest } = tracker();
    rows.input('en', '駅 まで', 'ja', 1000);
    rows.output('en', 'To the', 1200);
    rows.input('en', 'どの くらい', 'ja', 1400);
    rows.tick(3000); // 1.6 s quiet, but unfinished: still taking speech
    rows.input('en', 'かかり ます か', 'ja', 3100);
    expect(latest()).toHaveLength(1);
    rows.output('en', ' station, how long?', 5000);
    expect(latest()[0]?.translation).toBe('To the station, how long?');
    rows.tick(15_100);
    expect(latest()[0]?.final).toBe(true);
  });

  it('gives translated audio with no open row to the last row, even many seconds later', () => {
    const { rows, latest } = tracker();
    rows.input('en', 'すみません', 'ja', 1000);
    rows.output('en', 'Excuse me.', 1200);
    rows.tick(20_000); // final
    const id = latest()[0]?.id;
    expect(latest()[0]?.final).toBe(true);
    expect(rows.audio('en', 33_000)?.id).toBe(id); // 13 s after the row closed, as measured
  });

  it('ignores own-language transcripts and text without words, and never emits rows for silence', () => {
    const { rows, events } = tracker();
    rows.input('en', ' Hello there.', 'en', 1000); // the other session translates this
    rows.input('ja', '。', 'en', 1100);
    expect(rows.audio('ja', 1200)).toBeNull(); // audio that belongs to no visible row is not played
    rows.tick(20000);
    expect(events).toEqual([]);
  });

  it('accepts a translation that arrives without any source transcript', () => {
    const { rows, latest } = tracker();
    rows.output('ja', 'こんにちは。', 1000);
    expect(latest()[0]).toMatchObject({ original: '', translation: 'こんにちは。', sourceLanguage: 'en', targetLanguage: 'ja' });
  });

  it('starts a new row when the other person spoke in between (own-language transcript), and seals across sessions', () => {
    const { rows, latest } = tracker();
    rows.input('en', '今日 は', 'ja', 1000);
    rows.output('en', 'Today', 1200);
    rows.input('ja', ' Hi.', 'en', 2000); // the ja-target session opens a row: the en row is sealed
    rows.input('en', ' Hi.', 'en', 2100); // own language for the en-target session
    rows.output('en', ' is nice.', 2500); // late tail still goes to the sealed row
    rows.input('en', 'はい', 'ja', 3000); // new speech after the other person: a new row
    const all = latest();
    expect(all.map((row) => row.original)).toEqual(['今日は', 'Hi.', 'はい']);
    expect(all[0]).toMatchObject({ translation: 'Today is nice.', final: true });
  });

  it('never dates a row by a stale transcript that the other session sent after this one', () => {
    const { rows, latest } = tracker();
    // The ja-target session hears "Excuse" first and opens a row; the en-target session's
    // own-language copy of the same word comes seven seconds later.
    rows.input('ja', ' Excuse', 'en', 208_510);
    rows.input('en', ' Excuse', 'en', 215_540);
    rows.tick(229_000);
    rows.input('ja', ' Thank you.', 'en', 230_000);
    rows.tick(260_000);
    // A minute later someone says "Excuse me" again: this row must not take the old time.
    rows.input('ja', ' Excuse', 'en', 268_080);
    expect(latest().map((row) => row.at)).toEqual([208_510, 230_000, 268_080]);
  });

  it('dates a row by the other session\'s earlier transcript of the same words', () => {
    const { rows, latest } = tracker();
    rows.input('ja', '歩い て 10', 'ja', 19_860); // the ja-target session hears Japanese first
    rows.input('ja', ' Great.', 'en', 22_260); // then English, which it translates
    rows.input('en', '歩い て 10', 'ja', 23_520); // the en-target session is seconds behind
    const [great, walk] = latest();
    expect(walk?.at).toBe(19_860);
    expect(great?.at).toBe(22_260);
  });

  it('keeps a stalled row open while its speaker is still talking', () => {
    const { rows, latest } = tracker();
    const local = { lastAt: 0, burstStart: 500 };
    rows.input('en', 'こんにちは 。', 'ja', 1000);
    rows.output('en', 'Hello.', 1100);
    for (let t = 1200; t <= 6000; t += 250) {
      local.lastAt = t;
      rows.tick(t, local);
    }
    rows.input('en', '今日 は', 'ja', 6000);
    expect(latest()).toHaveLength(1);
    // A new burst of speech after a pause does not hold the row: new speech gets a new row.
    rows.output('en', ' Today.', 6100);
    rows.tick(7700, { lastAt: 7700, burstStart: 7000 });
    rows.input('en', 'はい', 'ja', 8000);
    expect(latest().map((row) => row.original)).toEqual(['こんにちは。今日は', 'はい']);
    expect(latest()[0]?.final).toBe(true);
  });

  it('ends any row at the upper bound', () => {
    const { rows, latest } = tracker();
    for (let t = 0; t <= 46_000; t += 1000) {
      rows.input('en', 'あ ', 'ja', t);
      rows.output('en', 'Ah ', t + 10);
      rows.tick(t + 20);
    }
    expect(latest().length).toBeGreaterThan(1);
    expect(latest()[0]?.final).toBe(true);
  });

  it('drops a third language in the partner-target session, so only one session answers', () => {
    const { rows, latest } = tracker();
    rows.input('ja', '안녕 하세요', 'ko', 1000);
    rows.output('ja', 'こんにちは', 1200);
    rows.input('en', '안녕 하세요', 'ko', 1000);
    rows.output('en', 'Hello', 1200);
    // One row, from the home-target session; its language is the configured pair's.
    expect(latest().map((row) => `${row.sourceLanguage}->${row.targetLanguage}`)).toEqual(['ja->en']);
  });
});

/**
 * Real delta sequences from the second 10-minute AT-5 run (tests/.cache/live/, run 2), in
 * milliseconds from the start of streaming: [t, session target, in|out, languageCode, text].
 */
type Delta = [number, string, 'in' | 'out', string, string];

function play(deltas: Delta[], until: number) {
  const events: ConversationRow[] = [];
  const rows = new RowTracker({
    slots: [
      { target: 'ja', assumedSource: 'en', accepts: (l) => l === 'en' },
      { target: 'en', assumedSource: 'ja', accepts: (l) => l !== 'en' },
    ],
    onRow: (row) => events.push(row),
  });
  let t = deltas[0]![0];
  for (const [at, target, kind, language, text] of deltas) {
    for (; t < at; t += 250) rows.tick(t);
    if (kind === 'in') rows.input(target, text, language, at);
    else rows.output(target, text, at);
  }
  for (; t <= until; t += 250) rows.tick(t);
  const byId = new Map<string, ConversationRow>();
  for (const row of events) byId.set(row.id, row);
  return [...byId.values()];
}

describe('translation tails, from a real run', () => {
  // dialogue-1 turn 5 ("かしこまりました。すぐにお持ちします。"): the session sent " away." 15.5 s
  // after "...bring it right", before the next utterance. It belongs to the unfinished row,
  // which therefore waits up to 20 s instead of 10 s.
  const lateTail: Delta[] = [
    [443883, "en", "in", "ja", "かしこまり まし た 。 すぐ"],
    [443884, "en", "out", "en", " Understood."],
    [444804, "en", "in", "ja", "に お 持ち し ます 。"],
    [445160, "en", "out", "en", " I'll bring it right"],
    [452102, "ja", "in", "en", " Excuse"],
    [452416, "ja", "out", "ja", "すみません、"],
    [452524, "ja", "in", "en", " me, do you know"],
    [452914, "ja", "in", "en", " how to get to"],
    [453288, "ja", "in", "en", " Shibuya station from"],
    [453608, "ja", "in", "en", " here?"],
    [453747, "ja", "out", "ja", "ここから"],
    [453954, "ja", "out", "ja", "渋谷駅への"],
    [453984, "ja", "in", "ja", "渋谷 駅"],
    [454536, "ja", "in", "ja", "です ね 。 この"],
    [456213, "ja", "in", "ja", "道 を まっすぐ"],
    [457114, "ja", "in", "ja", "行っ て"],
    [458014, "ja", "in", "ja", "2 つ 目 の"],
    [459312, "ja", "in", "ja", "信号 を 右 に"],
    [460643, "en", "out", "en", " away."],
    [460643, "ja", "in", "ja", "曲がっ て ください 。"],
    [462811, "ja", "in", "en", " Is it far? Can"],
    [463238, "ja", "out", "ja", "遠いですか?"],
    [465698, "ja", "in", "en", " I walk there?"],
    [465905, "ja", "out", "ja", "歩いて"],
    [466393, "ja", "out", "ja", "行けますか?"],
    [466427, "ja", "in", "ja", "歩い て 10 分"],
    [466764, "ja", "in", "ja", "くらい な の で"],
    [467013, "en", "in", "en", " Excuse"],
    [467113, "ja", "in", "ja", "大丈夫 だ と"],
    [467463, "en", "in", "en", " me, do you know"],
    [467495, "ja", "in", "ja", "思い ます よ 。"],
    [467867, "en", "in", "en", " how to get to"],
    [468321, "en", "in", "en", " Shibuya station from"],
    [468770, "en", "in", "en", " here?"],
    [469549, "en", "in", "ja", "渋谷 駅"],
    [469549, "ja", "in", "en", " Great. Thank you"],
    [469552, "en", "out", "en", " Shibuya Station,"],
    [469978, "en", "in", "ja", "です ね 。 この"],
    [469979, "ja", "out", "ja", "良かったです。"],
    [469980, "en", "out", "en", " right?"],
    [470419, "en", "in", "ja", "道 を まっすぐ"],
    [470465, "en", "in", "ja", "行っ て"],
  ];

  it('a late tail joins its unfinished row instead of becoming a stray row', () => {
    const rows = play(lateTail, 500_000).filter((row) => row.targetLanguage === 'en');
    expect(rows.map((row) => row.translation)).toEqual(["Understood. I'll bring it right away.", 'Shibuya Station, right?']);
    expect(rows[0]?.original).toBe('かしこまりました。すぐにお持ちします。');
    expect(rows[1]?.original).toBe('渋谷駅ですね。この道をまっすぐ行って');
    expect(rows.every((row) => row.final)).toBe(true);
  });

  // dialogue-3 turn 4 ("That sounds fun! ... should I bring anything?"): the model never sent
  // the end of "何か持って"; the session's next output is the next utterance's translation and
  // must stay with that utterance (giving it to the old row was tried and made 5 segments worse).
  const droppedTail: Delta[] = [
    [405448, "ja", "in", "ja", "ない ?"],
    [405808, "ja", "in", "en", " That sounds"],
    [406148, "ja", "out", "ja", "それは"],
    [406198, "ja", "in", "en", " fun. What time"],
    [406402, "ja", "out", "ja", "楽しそうですね。"],
    [406585, "ja", "in", "en", " should I come?"],
    [406900, "ja", "out", "ja", "何時に"],
    [406913, "ja", "in", "en", " And should I bring"],
    [407137, "ja", "out", "ja", "行けばいいですか?"],
    [407276, "ja", "in", "en", " anything?"],
    [407663, "ja", "out", "ja", "何か持って"],
    [407673, "ja", "in", "ja", "お 昼 の"],
    [408069, "ja", "in", "ja", "12 時 頃 に"],
    [408425, "ja", "in", "ja", "来 て くれれ ば いい"],
    [408711, "en", "in", "ja", "週末"],
    [408812, "ja", "in", "ja", "よ 。 飲み物"],
    [408882, "en", "out", "en", " The weekend"],
    [409124, "en", "in", "ja", "って 何 か"],
    [409489, "ja", "in", "ja", "だけ 持っ て き て 。"],
    [409913, "en", "in", "ja", "予定 ある ?"],
    [409917, "en", "out", "en", " Do you have any plans?"],
    [409918, "en", "in", "en", " Not"],
    [410354, "en", "in", "en", " really. I was just"],
    [410741, "en", "in", "en", " going to stay home"],
    [412016, "en", "in", "en", " and clean."],
    [412017, "en", "in", "en", " Why?"],
    [412018, "ja", "in", "en", " Okay, I'll"],
    [412018, "ja", "out", "ja", "わかりました、"],
    [412067, "ja", "in", "en", " bring some"],
    [412478, "ja", "out", "ja", "何か"],
    [412479, "en", "in", "ja", "友達 と バーベキュー"],
    [412957, "en", "out", "en", " I'm having"],
    [412958, "en", "in", "ja", "する ん だ けど"],
    [412982, "ja", "in", "en", " drinks. See you on"],
    [413357, "ja", "out", "ja", "飲み物を持って行きます。"],
    [413357, "en", "out", "en", " a barbecue"],
    [413364, "en", "in", "ja", "一緒 に 来"],
  ];

  it('when the model drops a tail, the next utterance keeps its first sentence', () => {
    const rows = play(droppedTail, 450_000).filter((row) => row.targetLanguage === 'ja');
    expect(rows.map((row) => row.translation)).toEqual([
      'それは楽しそうですね。何時に行けばいいですか?何か持って',
      'わかりました、何か飲み物を持って行きます。',
    ]);
    expect(rows[1]?.original).toBe("Okay, I'll bring some drinks. See you on");
  });
});
