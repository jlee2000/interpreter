// AT-4's runner, checked without the network: the real engine and VAD on the real fixtures,
// with a fake service that answers from the manifest, and fakes that go wrong on purpose.
import { describe, expect, it } from 'vitest';
import type { GeminiService, ModelConfig, UtteranceTranslation } from '../../../src/contracts';
import { GeminiError } from '../../../src/contracts';
import { evaluate, locateSamples, summarise, type EvaluateDeps, type JudgeFn } from '../../at/at4';
import { wavSamples } from '../../lib/at';
import type { AudioFixture } from '../../lib/types';
import { fixtureSamples, loadManifest } from '../audio/helpers/signals';
import { FakeGemini } from './fakes';

const manifest = loadManifest();
const byId = (id: string) => {
  const fixture = manifest.fixtures.find((f) => f.id === id);
  if (!fixture) throw new Error(`no fixture ${id}`);
  return fixture;
};
const MODELS: ModelConfig = { apiVersion: 'v1beta', liveTranslate: 'x', text: 'x', vision: 'x', audio: 'x', judge: 'x', thinking: {} };

type Answer = (segmentTexts: AudioFixture['segments'], fixture: AudioFixture, call: number) => UtteranceTranslation;

/** A service that hears exactly what the manifest says is in the audio it is sent. */
function oracle(fixture: AudioFixture, samples: Int16Array, answer?: Answer): GeminiService {
  const fake = new FakeGemini();
  fake.respond = (call, index) => {
    const pcm = wavSamples(call.wav);
    const where = locateSamples(pcm, samples);
    if (!where) throw new Error('utterance not found in fixture');
    const start = where.start / 16000;
    const end = where.end / 16000;
    const heard = fixture.segments.filter((s) => Math.min(end, s.endSec) - Math.max(start, s.startSec) > 0.1);
    if (answer) return answer(heard, fixture, index);
    if (heard.length === 0) return { isSpeech: false, detectedLanguage: 'en', transcript: '', translation: '' };
    return {
      isSpeech: true,
      detectedLanguage: heard[0]?.language ?? 'en',
      transcript: heard.map((s) => s.text).join(' '),
      translation: heard.map((s) => s.referenceTranslation).join(' '),
    };
  };
  return fake;
}

const passJudge: JudgeFn = (payload) => Promise.resolve({ pass: payload.candidate === payload.reference, reason: 'compared' });

function deps(overrides: Partial<EvaluateDeps> = {}): EvaluateDeps {
  return {
    serviceFor: (fixture, samples) => oracle(fixture, samples),
    judge: passJudge,
    models: MODELS,
    samplesOf: fixtureSamples,
    ...overrides,
  };
}

describe('AT-4 runner with a perfect service', () => {
  it('passes on every fixture: one row per segment, right language, dialogues in order, silence empty', async () => {
    const reports = await evaluate(manifest.fixtures, deps());
    const result = summarise(reports);
    expect(result.failures).toEqual([]);
    expect(result.status).toBe('PASS');
    const segments = manifest.fixtures.reduce((n, f) => n + f.segments.length, 0);
    expect(result.metrics.segments).toBe(segments);
    expect(result.metrics.rows).toBe(segments);
    expect(result.metrics.utterancesSent).toBe(segments);
    expect(result.metrics.judgePct).toBe(100);
    expect(result.metrics.segmentsSplit).toBe(0);
    expect(result.metrics.utterancesMerged).toBe(0);
    expect(result.metrics.silenceUtterancesSent).toBe(0);
    expect(result.metrics.speechLocaleCorrect).toBe(true);
    for (const report of reports) {
      for (const call of report.calls) expect(call.direction).toBe('auto');
    }
  });
});

describe('AT-4 runner catches what goes wrong', () => {
  it('a wrong detected language fails the language check for that segment only', async () => {
    const fixture = byId('ja-greeting');
    const reports = await evaluate(
      [fixture, byId('en-greeting')],
      deps({
        serviceFor: (f, samples) =>
          oracle(f, samples, (heard) => ({
            isSpeech: true,
            detectedLanguage: 'en', // always English
            transcript: heard.map((s) => s.text).join(' '),
            translation: heard.map((s) => s.referenceTranslation).join(' '),
          })),
      }),
    );
    const result = summarise(reports);
    expect(result.status).toBe('FAIL');
    expect(result.metrics.languageCorrect).toBe(1);
    expect(result.failures.map((f) => [f.input, f.reason])).toContainEqual(['ja-greeting #1', 'detected language']);
  });

  it('a poor transcript fails the similarity check and is listed with what came back', async () => {
    const reports = await evaluate(
      [byId('en-question')],
      deps({
        serviceFor: (f, samples) =>
          oracle(f, samples, (heard) => ({
            isSpeech: true,
            detectedLanguage: 'en',
            transcript: 'something else entirely',
            translation: heard[0]?.referenceTranslation ?? '',
          })),
      }),
    );
    const result = summarise(reports);
    expect(result.status).toBe('FAIL');
    expect(result.metrics.similarityPassed).toBe(0);
    expect(result.failures[0]).toMatchObject({ input: 'en-question #1', actual: 'something else entirely' });
  });

  it('judge failures below 90% fail the test and are listed with the reason', async () => {
    const judge: JudgeFn = () => Promise.resolve({ pass: false, reason: 'the time is wrong' });
    const result = summarise(await evaluate([byId('en-date-time'), byId('ja-date-time')], deps({ judge })));
    expect(result.status).toBe('FAIL');
    expect(result.metrics.judgePct).toBe(0);
    expect(result.failures.every((f) => f.reason === 'judge: the time is wrong')).toBe(true);
  });

  it('a row for silence fails', async () => {
    const result = summarise(
      await evaluate(
        [byId('silence-room')],
        deps({
          // Even if the VAD sent something, a hallucinating model would make a row.
          engineOptions: { vad: { minOnsetDb: -70, minContinueDb: -75, onsetMarginDb: 1, continueMarginDb: 0.5 } },
          serviceFor: () => {
            const fake = new FakeGemini();
            fake.respond = () => ({ isSpeech: true, detectedLanguage: 'ja', transcript: '大丈夫', translation: 'Are you okay?' });
            return fake;
          },
        }),
      ),
    );
    expect(result.status).toBe('FAIL');
    expect(result.metrics.silenceRows).toBeGreaterThan(0);
  });

  it('a VAD that splits turns is reported as splits, and as a row-count failure for a dialogue', async () => {
    // An end silence shorter than the pauses inside sentences splits them.
    const reports = await evaluate([byId('dialogue-1'), byId('ja-greeting')], deps({ engineOptions: { vad: { endSilenceMs: 200 } } }));
    const result = summarise(reports);
    expect(Number(result.metrics.segmentsSplit)).toBeGreaterThan(0);
    expect(result.failures.some((f) => f.input === 'dialogue-1' && f.reason === 'dialogue row count')).toBe(true);
    // The utterance fixture's split rows were joined for the text checks.
    const greeting = reports.find((r) => r.id === 'ja-greeting');
    const segment = greeting?.segments[0];
    expect(segment?.split).toBe(true);
    expect(segment?.rows.length).toBe(segment?.calls.length);
    expect(segment?.original).toBe(segment?.rows.map((r) => r.original).join(' '));
    // A split is not a failure for an utterance fixture, only a metric.
    expect(greeting?.failures.some((f) => f.reason === 'dialogue row count')).toBe(false);
  });

  it('a VAD that merges turns fails the dialogue', async () => {
    const result = summarise(await evaluate([byId('dialogue-2')], deps({ engineOptions: { vad: { endSilenceMs: 1500 } } })));
    expect(result.status).toBe('FAIL');
    expect(Number(result.metrics.utterancesMerged)).toBeGreaterThan(0);
  });

  it('a fatal service error is listed and ends that fixture cleanly', async () => {
    const result = summarise(
      await evaluate(
        [byId('en-thanks')],
        deps({
          serviceFor: () => {
            const fake = new FakeGemini();
            fake.respond = () => {
              throw new GeminiError('bad-key', 'API key not valid');
            };
            return fake;
          },
        }),
      ),
    );
    expect(result.status).toBe('FAIL');
    expect(result.failures.some((f) => f.actual.includes('gemini'))).toBe(true);
  });
});
