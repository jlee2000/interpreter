/**
 * L-audit repro: can AT-5's checks pass a wrong result? Offline, no API, no judge.
 *
 *   npx tsx verification/audit/repro/at5-attribution.mts
 *
 * Loads the cached 10-minute run behind verification/at5/ (key 5bda04c6...), runs the
 * runner's own evaluate() on it, then injects rows that the work order says must not exist
 * and evaluates again:
 *   A. the WRONG session answers a Japanese utterance (a ja-target row with a translation and
 *      no source transcript, which is what a session that answered its own language would
 *      produce: own-language input deltas never open a row), with 2 s of speech audio;
 *   B. a translation-only row with 1.5 s of speech audio appears in the middle of a silence
 *      fixture (a hallucination);
 *   C. a row WITH a source transcript appears in the middle of a silence fixture, worded like
 *      an earlier utterance.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { evaluate } from '../../../scripts/live/evaluate.ts';
import type { RunLog, RowRecord } from '../../../scripts/live/harness.ts';
import type { AudioManifest } from '../../../tests/lib/types.ts';

const ROOT = resolve(import.meta.dirname, '../../..');
const KEY = '5bda04c6953365a739490979';
const cached = JSON.parse(readFileSync(resolve(ROOT, 'tests/.cache/live', `${KEY}-main.json`), 'utf8')) as { log: RunLog };
const manifest = JSON.parse(readFileSync(resolve(ROOT, 'tests/fixtures/audio/manifest.json'), 'utf8')) as AudioManifest;

function summary(log: RunLog) {
  const { plays, attributions } = evaluate(log, manifest);
  const single = plays.filter((p) => p.correctSession !== undefined);
  const how = { text: 0, time: 0, none: 0 };
  for (const a of attributions) how[a.how] += 1;
  return {
    plays,
    attributions,
    rightSession: `${single.filter((p) => p.correctSession).length}/${single.length}`,
    dialogues: `${plays.filter((p) => p.dialogue?.ok).length}/${plays.filter((p) => p.dialogue).length}`,
    silence: `${plays.filter((p) => p.silence?.ok).length}/${plays.filter((p) => p.silence).length}`,
    attributedBy: how,
  };
}

const base = summary(cached.log);
console.log('baseline (the evidence run):', { rightSession: base.rightSession, dialogues: base.dialogues, silence: base.silence, attributedBy: base.attributedBy });

const firstPlay = (id: string) => {
  const play = cached.log.plays.find((p) => p.id === id);
  if (!play) throw new Error(`no play ${id}`);
  return play;
};

const target = firstPlay('ja-greeting');
const before = base.plays.find((p) => p.play.index === target.index);
console.log(`\nplay ${target.index} ${target.id} at ${target.startT} ms: correctSession before = ${before?.correctSession}`);

const silence = firstPlay('silence-room');
const silenceBefore = base.plays.find((p) => p.play.index === silence.index)?.silence;
console.log(`play ${silence.index} ${silence.id} ${silence.startT}..${silence.endT} ms: silence.ok before = ${silenceBefore?.ok}`);

const row = (r: Partial<RowRecord> & Pick<RowRecord, 'id' | 'at' | 'sourceLanguage' | 'targetLanguage' | 'original' | 'translation'>): RowRecord => ({
  final: true,
  firstTranslationT: r.at + 200,
  finalT: r.at + 10_000,
  ...r,
});

// A: the ja-target session (rows en->ja) answers the Japanese greeting.
const wrongSession = row({ id: 'injected-A', at: target.startT + 1500, sourceLanguage: 'en', targetLanguage: 'ja', original: '', translation: 'おはようございます。はじめまして。' });
// A2: the same, during a later Japanese utterance (an English one has played before it).
const target2 = firstPlay('ja-question');
const wrongSession2 = row({ id: 'injected-A2', at: target2.startT + 1500, sourceLanguage: 'en', targetLanguage: 'ja', original: '', translation: '日本に来るのは初めてですか?' });
// B: a translation-only hallucination in the middle of the silence fixture, from the en-target session.
const hallucination = row({ id: 'injected-B', at: silence.startT + 4000, sourceLanguage: 'ja', targetLanguage: 'en', original: '', translation: 'Thank you for watching.' });
// C: a hallucination with a source transcript in the middle of the silence fixture.
const sourced = row({ id: 'injected-C', at: silence.startT + 6000, sourceLanguage: 'ja', targetLanguage: 'en', original: 'ありがとうございます。', translation: 'Thank you very much.' });

const mutated: RunLog = {
  ...cached.log,
  rows: [...cached.log.rows, wrongSession, wrongSession2, hallucination, sourced].sort((a, b) => a.at - b.at),
  audio: [
    ...cached.log.audio,
    ...Array.from({ length: 8 }, (_, i) => ({ t: wrongSession.at + 300 + i * 250, target: 'ja', rowId: wrongSession.id, ms: 250, peak: 9000 })),
    ...Array.from({ length: 8 }, (_, i) => ({ t: wrongSession2.at + 300 + i * 250, target: 'ja', rowId: wrongSession2.id, ms: 250, peak: 9000 })),
    ...Array.from({ length: 6 }, (_, i) => ({ t: hallucination.at + 300 + i * 250, target: 'en', rowId: hallucination.id, ms: 250, peak: 9000 })),
    ...Array.from({ length: 4 }, (_, i) => ({ t: sourced.at + 300 + i * 250, target: 'en', rowId: sourced.id, ms: 250, peak: 9000 })),
  ],
};

const after = summary(mutated);
const where = (id: string) => {
  const a = after.attributions.find((x) => x.row.id === id);
  return a?.instance ? `${a.how} -> ${a.instance.fixture.id}#${a.instance.segmentIndex} (play ${a.instance.play.index}, started ${a.instance.startT} ms)` : `${a?.how ?? 'missing'}`;
};
console.log('\nafter injecting A, A2, B and C:', { rightSession: after.rightSession, dialogues: after.dialogues, silence: after.silence, attributedBy: after.attributedBy });
const targetAfter = after.plays.find((p) => p.play.index === target.index);
console.log(`A wrong-session row with 2 s of speech audio during ${target.id}: attributed ${where('injected-A')}`);
console.log(`  ${target.id} correctSession after = ${targetAfter?.correctSession}; its wrongRows = ${targetAfter?.segments[0]?.wrongRows.length}; wrongAudioMs = ${targetAfter?.segments[0]?.wrongAudioMs}`);
const target2Before = base.plays.find((p) => p.play.index === target2.index);
const target2After = after.plays.find((p) => p.play.index === target2.index);
console.log(`A2 wrong-session row with 2 s of speech audio during ${target2.id} (play ${target2.index}): attributed ${where('injected-A2')}`);
console.log(`  ${target2.id} correctSession before = ${target2Before?.correctSession}, after = ${target2After?.correctSession}; wrongRows = ${target2After?.segments[0]?.wrongRows.length}; wrongAudioMs = ${target2After?.segments[0]?.wrongAudioMs}`);
const silenceAfter = after.plays.find((p) => p.play.index === silence.index)?.silence;
console.log(`B translation-only row with 1.5 s of speech audio inside ${silence.id}: attributed ${where('injected-B')}`);
console.log(`C sourced row with 1 s of speech audio inside ${silence.id}: attributed ${where('injected-C')}`);
console.log(`  ${silence.id} silence.ok after = ${silenceAfter?.ok}; rows flagged = ${silenceAfter?.rows.length}; audioMs flagged = ${silenceAfter?.audioMs}; excused as earlier tail = ${silenceAfter?.earlierTailMs} ms (was ${silenceBefore?.earlierTailMs})`);
