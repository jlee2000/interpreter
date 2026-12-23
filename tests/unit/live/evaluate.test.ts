/**
 * The AT-5 checks themselves (scripts/live/evaluate.ts): a wrong session answering, or a row
 * made up during silence, must fail them; a genuine late row must not (audit L-01). Built on
 * the committed fixture manifest; the cached-run cases run only where tests/.cache/live exists.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluate, lastAnswerPerSession, latencyStats } from '../../../scripts/live/evaluate';
import type { AudioRecord, PlayRecord, RowRecord, RunLog } from '../../../scripts/live/harness';
import { loadRecording, playsFromRecording, replay } from '../../../scripts/live/recording';
import { scheduleItems } from '../../../scripts/live/instruction-schedule';
import type { AudioManifest } from '../../lib/types';

const ROOT = resolve(import.meta.dirname, '../../..');
const manifest = JSON.parse(readFileSync(resolve(ROOT, 'tests/fixtures/audio/manifest.json'), 'utf8')) as AudioManifest;
const fixture = (id: string) => manifest.fixtures.find((f) => f.id === id)!;

/** Plays back to back with 5 s gaps, starting at 1 s. */
function schedule(ids: string[]): PlayRecord[] {
  let t = 1000;
  return ids.map((id, index) => {
    const startT = t;
    const endT = startT + fixture(id).durationSec * 1000;
    t = endT + 5000;
    return { index, id, startT, endT };
  });
}

const row = (r: Partial<RowRecord> & Pick<RowRecord, 'id' | 'at' | 'sourceLanguage' | 'targetLanguage' | 'original' | 'translation'>): RowRecord => ({
  final: true,
  firstTranslationT: r.at + 200,
  finalT: r.at + 10_000,
  ...r,
});
const speech = (rowId: string, target: string, from: number, count: number): AudioRecord[] =>
  Array.from({ length: count }, (_, i) => ({ t: from + i * 250, target, rowId, ms: 250, peak: 9000 }));

/** A run in which every utterance got its correct answer, 2 s after it began. */
function healthyRun(ids: string[]): RunLog {
  const plays = schedule(ids);
  const rows: RowRecord[] = [];
  const audio: AudioRecord[] = [];
  for (const play of plays) {
    const f = fixture(play.id);
    for (const [i, segment] of f.segments.entries()) {
      const other = segment.language === 'ja' ? 'en' : 'ja';
      const id = `ok-${play.index}-${i}`;
      const at = play.startT + segment.startSec * 1000 + 2000;
      rows.push(row({ id, at, sourceLanguage: segment.language, targetLanguage: other, original: segment.text, translation: segment.referenceTranslation }));
      audio.push(...speech(id, other, at + 500, 4));
    }
  }
  return {
    t0Epoch: 0,
    model: 'test',
    connectMs: 0,
    plays,
    rows,
    audio,
    states: [],
    traces: [],
    notices: [],
    fatal: null,
    endState: 'listening',
    seconds: 0,
    measurements: [],
  };
}

const IDS = ['ja-greeting', 'en-greeting', 'ja-question', 'silence-room', 'en-question'];
const playOf = (log: RunLog, id: string) => log.plays.find((p) => p.id === id)!;
const resultOf = (log: RunLog, id: string) => evaluate(log, manifest).plays.find((p) => p.play.id === id)!;
const withRows = (log: RunLog, rows: RowRecord[], audio: AudioRecord[] = []): RunLog => ({
  ...log,
  rows: [...log.rows, ...rows].sort((a, b) => a.at - b.at),
  audio: [...log.audio, ...audio],
});

describe('AT-5 checks: the other session stays silent', () => {
  it('a healthy run passes', () => {
    const log = healthyRun(IDS);
    const { plays } = evaluate(log, manifest);
    expect(plays.filter((p) => p.correctSession !== undefined).every((p) => p.correctSession)).toBe(true);
    expect(resultOf(log, 'silence-room').silence?.ok).toBe(true);
  });

  it('the wrong session answering (a row with no source text) fails the fixture that was playing', () => {
    const base = healthyRun(IDS);
    const greeting = playOf(base, 'ja-greeting');
    // The ja-target session answers the Japanese greeting: own-language input never opens a row,
    // so its output makes a row with an empty original. This is case A of the audit.
    const wrong = row({ id: 'A', at: greeting.startT + 1500, sourceLanguage: 'en', targetLanguage: 'ja', original: '', translation: 'おはようございます。' });
    const log = withRows(base, [wrong], speech('A', 'ja', wrong.at + 300, 8));
    const result = resultOf(log, 'ja-greeting');
    expect(result.correctSession).toBe(false);
    expect(result.segments[0]?.wrongRows.map((r) => r.id)).toEqual(['A']);
    expect(result.segments[0]?.wrongAudioMs).toBe(2000);
  });

  it('is never credited away to an earlier utterance in the other language (case A2)', () => {
    const base = healthyRun(IDS);
    const question = playOf(base, 'ja-question'); // played after en-greeting
    const wrong = row({ id: 'A2', at: question.startT + 1500, sourceLanguage: 'en', targetLanguage: 'ja', original: '', translation: '日本に来るのは初めてですか?' });
    const log = withRows(base, [wrong], speech('A2', 'ja', wrong.at + 300, 8));
    expect(resultOf(log, 'ja-question').correctSession).toBe(false);
    expect(resultOf(log, 'en-greeting').correctSession).toBe(true);
  });

  it('the right session writing the other language counts as answering speech that was not its own', () => {
    const base = healthyRun(IDS);
    const question = playOf(base, 'en-question');
    const log: RunLog = { ...base, rows: base.rows.filter((r) => r.at < question.startT), audio: [] };
    // The ja-target session, during an English utterance, writes English: it is translating the
    // earlier Japanese speech (seen with the rejected system instruction).
    const english = row({ id: 'E', at: question.startT + 2500, sourceLanguage: 'en', targetLanguage: 'ja', original: '', translation: "This is my first time coming to Japan, isn't it?" });
    const result = resultOf(withRows(log, [english]), 'en-question');
    expect(result.correctSession).toBe(false);
    expect(result.segments[0]?.wrongRows.map((r) => r.id)).toEqual(['E']);
  });

  it('a translation with no source text in the right direction still counts as an answer', () => {
    const base = healthyRun(IDS);
    const question = playOf(base, 'en-question');
    const log: RunLog = { ...base, rows: base.rows.filter((r) => r.at < question.startT), audio: [] };
    const tail = row({ id: 'T', at: question.startT + 2500, sourceLanguage: 'en', targetLanguage: 'ja', original: '', translation: 'どのくらい東京に住んでいますか?' });
    const result = resultOf(withRows(log, [tail]), 'en-question');
    expect(result.correctSession).toBe(true);
    expect(result.segments[0]?.candidate).toBe('どのくらい東京に住んでいますか?');
  });
});

describe('AT-5 checks: silence gives nothing', () => {
  it('a translation-only row made up during silence fails it (case B)', () => {
    const base = healthyRun(IDS);
    const silence = playOf(base, 'silence-room');
    const made = row({ id: 'B', at: silence.startT + 4000, sourceLanguage: 'ja', targetLanguage: 'en', original: '', translation: 'Thank you for watching.' });
    const result = resultOf(withRows(base, [made], speech('B', 'en', made.at + 300, 6)), 'silence-room');
    expect(result.silence?.ok).toBe(false);
    expect(result.silence?.rows.map((r) => r.id)).toEqual(['B']);
    expect(result.silence?.audioMs).toBe(1500);
  });

  it('a sourced row made up during silence fails it, even if it resembles something said earlier (case C)', () => {
    const base = healthyRun(IDS);
    const silence = playOf(base, 'silence-room');
    const made = row({ id: 'C', at: silence.startT + 6000, sourceLanguage: 'ja', targetLanguage: 'en', original: 'ありがとうございます。', translation: 'Thank you very much.' });
    const result = resultOf(withRows(base, [made], speech('C', 'en', made.at + 300, 4)), 'silence-room');
    expect(result.silence?.ok).toBe(false);
    expect(result.silence?.rows.map((r) => r.id)).toEqual(['C']);
  });

  it('a row charged to the silence by time (it began just after) fails it too', () => {
    const base = healthyRun(IDS);
    const silence = playOf(base, 'silence-room');
    const made = row({ id: 'D', at: silence.endT + 3000, sourceLanguage: 'ja', targetLanguage: 'en', original: '', translation: 'Hello.' });
    expect(resultOf(withRows(base, [made]), 'silence-room').silence?.ok).toBe(false);
  });

  it('a genuine late row (the previous utterance, transcribed late) is excused', () => {
    const base = healthyRun(IDS);
    const silence = playOf(base, 'silence-room');
    const question = fixture('ja-question').segments[0]!;
    const log: RunLog = { ...base, rows: base.rows.filter((r) => !r.original.startsWith(question.text.slice(0, 5))) };
    const late = row({ id: 'L', at: silence.startT + 3000, sourceLanguage: 'ja', targetLanguage: 'en', original: question.text, translation: question.referenceTranslation });
    const after = withRows(log, [late], speech('L', 'en', late.at + 300, 6));
    const result = resultOf(after, 'silence-room');
    expect(result.silence?.ok).toBe(true);
    expect(result.silence?.earlierTailMs).toBe(1500);
    expect(resultOf(after, 'ja-question').segments[0]?.candidate).toBe(question.referenceTranslation);
  });
});

describe('AT-5 checks: latency and the end of the run', () => {
  it('counts unanswered plays as no output in the percentiles, and reports them', () => {
    const base = healthyRun(IDS);
    const question = playOf(base, 'en-question');
    const log: RunLog = { ...base, rows: base.rows.filter((r) => r.at < question.startT) };
    const stats = latencyStats(evaluate(log, manifest).plays);
    expect(stats).toMatchObject({ plays: 4, unanswered: 1, medianMs: 2200, p90Ms: null, answeredMedianMs: 2200, answeredP90Ms: 2200 });
  });

  it('a session that stopped answering fails "ended connected" even if the last fixture was answered', () => {
    const base = healthyRun(['en-greeting', 'ja-greeting', 'en-question', 'ja-question']);
    const enQuestion = playOf(base, 'en-question');
    // The ja-target session went dead: its answer to the last English fixture never came.
    const log: RunLog = { ...base, rows: base.rows.filter((r) => !(r.targetLanguage === 'ja' && r.at >= enQuestion.startT)) };
    const last = lastAnswerPerSession(evaluate(log, manifest).plays);
    expect(last).toEqual([
      { target: 'en', fixture: 'ja-question', play: 3, answered: true },
      { target: 'ja', fixture: 'en-question', play: 2, answered: false },
    ]);
  });
});

describe('AT-5 checks on recorded runs (only where tests/.cache/live exists)', () => {
  const runFile = resolve(ROOT, 'tests/.cache/live/5bda04c6953365a739490979-main.json');
  it.skipIf(!existsSync(runFile))('the audit injection into the second 10-minute run is caught', () => {
    const cached = (JSON.parse(readFileSync(runFile, 'utf8')) as { log: RunLog }).log;
    const before = evaluate(cached, manifest).plays;
    const first = (id: string) => cached.plays.find((p) => p.id === id)!;
    const greeting = first('ja-greeting');
    const question = first('ja-question');
    const silence = first('silence-room');
    const injected = [
      row({ id: 'injected-A', at: greeting.startT + 1500, sourceLanguage: 'en', targetLanguage: 'ja', original: '', translation: 'おはようございます。はじめまして。' }),
      row({ id: 'injected-A2', at: question.startT + 1500, sourceLanguage: 'en', targetLanguage: 'ja', original: '', translation: '日本に来るのは初めてですか?' }),
      row({ id: 'injected-B', at: silence.startT + 4000, sourceLanguage: 'ja', targetLanguage: 'en', original: '', translation: 'Thank you for watching.' }),
      row({ id: 'injected-C', at: silence.startT + 6000, sourceLanguage: 'ja', targetLanguage: 'en', original: 'ありがとうございます。', translation: 'Thank you very much.' }),
    ];
    const after = evaluate(withRows(cached, injected, [...speech('injected-A', 'ja', greeting.startT + 1800, 8), ...speech('injected-B', 'en', silence.startT + 4300, 6)]), manifest).plays;
    const right = (plays: typeof before) => plays.filter((p) => p.correctSession).length;
    expect(right(after)).toBe(right(before) - 2);
    expect(after.find((p) => p.play.index === greeting.index)?.correctSession).toBe(false);
    expect(after.find((p) => p.play.index === question.index)?.correctSession).toBe(false);
    expect(before.find((p) => p.play.index === silence.index)?.silence?.ok).toBe(true);
    expect(after.find((p) => p.play.index === silence.index)?.silence?.rows.map((r) => r.id)).toEqual(['injected-B', 'injected-C']);
  });

  const instructionFile = resolve(ROOT, 'tests/.cache/live/instruction-with.jsonl');
  it.skipIf(!existsSync(instructionFile))('the system-instruction run, where a session wrote text with an empty original, is flagged', async () => {
    const { wavSamples, readFixture } = await import('../../lib/at');
    const entries = loadRecording(instructionFile);
    const t0 = (entries.find((e) => e.kind === 'mark' && e.event === 't0') as { t: number }).t;
    const plays = playsFromRecording(entries, scheduleItems(manifest, (file) => wavSamples(readFixture(`audio/${file}`)).length));
    const replayed = replay(entries, { home: 'en', partner: 'ja' });
    const log: RunLog = {
      ...healthyRun([]),
      plays,
      rows: replayed.rows.map((r) => ({ ...r, at: r.at - t0, firstTranslationT: null, finalT: null })),
    };
    const result = evaluate(log, manifest).plays;
    const flagged = result.filter((p) => p.segments.some((s) => s.wrongRows.some((r) => r.original === '')));
    // ja-greeting (the ja-target session answered Japanese) and en-interjection (it wrote English).
    expect(flagged.map((p) => p.play.id)).toEqual(['ja-greeting', 'en-interjection']);
    expect(flagged.every((p) => p.correctSession === false)).toBe(true);
  });
});
