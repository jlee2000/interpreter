import { describe, expect, it } from 'vitest';
import { ActivityMeter } from '../../../src/live/activity';
import { classifyClose } from '../../../src/live/errors';
import { base64ToInt16, int16ToBase64, peakOf, rmsOf } from '../../../src/live/pcm';
import { audioMessage, liveUrl, parseDurationMs, parseServerMessage, scrubSecret, setupMessage } from '../../../src/live/protocol';
import { appendDelta, cleanTranscript, hasWords } from '../../../src/live/text';
import { PhraseTrimmer } from '../../../src/live/trim';
import { FAKE_KEY, tone } from './fakes';

describe('Live protocol', () => {
  it('builds the documented endpoint with the key only in the key parameter', () => {
    const url = liveUrl(FAKE_KEY, 'v1beta');
    expect(url).toBe(
      `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${FAKE_KEY}`,
    );
    expect(liveUrl('a b&c', 'v1beta')).toContain('?key=a%20b%26c');
  });

  it('builds the setup message exactly as in the notes (translationConfig inside generationConfig)', () => {
    expect(setupMessage('gemini-4-live-translate', 'ja')).toEqual({
      setup: {
        model: 'models/gemini-4-live-translate',
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        generationConfig: {
          responseModalities: ['AUDIO'],
          translationConfig: { targetLanguageCode: 'ja', echoTargetLanguage: false },
        },
      },
    });
    expect((setupMessage('models/x', 'en').setup as { model: string }).model).toBe('models/x');
  });

  it('puts an optional system instruction directly under setup', () => {
    const setup = setupMessage('gemini-4-live-translate', 'en', 'Keep numbers exact.').setup as Record<string, unknown>;
    expect(setup.systemInstruction).toEqual({ parts: [{ text: 'Keep numbers exact.' }] });
    expect('systemInstruction' in (setupMessage('m', 'en').setup as Record<string, unknown>)).toBe(false);
  });

  it('sends 16 kHz PCM16 frames as realtimeInput audio', () => {
    const frame = new Int16Array([0, 1, -1, 32767, -32768]);
    const message = JSON.parse(audioMessage(frame)) as { realtimeInput: { audio: { data: string; mimeType: string } } };
    expect(message.realtimeInput.audio.mimeType).toBe('audio/pcm;rate=16000');
    expect([...base64ToInt16(message.realtimeInput.audio.data)]).toEqual([...frame]);
  });

  it('parses each kind of server message and skips deltas without text', () => {
    expect(parseServerMessage({ setupComplete: {} }).setupComplete).toBe(true);
    const input = parseServerMessage({ serverContent: { inputTranscription: { text: '今日 は', languageCode: 'ja' } } });
    expect(input.input).toEqual({ text: '今日 は', languageCode: 'ja' });
    expect(parseServerMessage({ serverContent: { outputTranscription: { languageCode: 'en' } } }).output).toBeNull();
    const samples = new Int16Array([5, -600, 7]);
    const audio = parseServerMessage({
      serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: int16ToBase64(samples) } }] } },
    });
    expect([...(audio.audio[0] ?? [])]).toEqual([5, -600, 7]);
    expect(parseServerMessage({ goAway: { timeLeft: '50s' } }).goAway).toEqual({ timeLeftMs: 50000 });
    const empty = parseServerMessage({ serverContent: {}, usageMetadata: { totalTokenCount: 50 } });
    expect(empty).toEqual({ setupComplete: false, input: null, output: null, audio: [], goAway: null, progress: true });
    expect(parseServerMessage({ serverContent: {} }).progress).toBe(false);
    expect(parseServerMessage('nonsense').setupComplete).toBe(false);
  });

  it('reads protobuf durations', () => {
    expect(parseDurationMs('49.5s')).toBe(49500);
    expect(parseDurationMs({ seconds: 3, nanos: 500_000_000 })).toBe(3500);
    expect(parseDurationMs('soon')).toBeNull();
  });

  it('scrubs the key in plain and URL-encoded form and any key parameter', () => {
    const secret = 'abc/def+ghi';
    expect(scrubSecret(`x ${secret} y`, secret)).toBe('x [key] y');
    expect(scrubSecret(`wss://h/p?key=${encodeURIComponent(secret)}&a=1`, secret)).toBe('wss://h/p?key=[key]&a=1');
    expect(scrubSecret('wss://h/p?key=anything', 'other')).toBe('wss://h/p?key=[key]');
  });

  it('classifies close codes', () => {
    const badKey = classifyClose(1007, 'API key not valid. Please pass a valid API key.');
    expect(badKey).toMatchObject({ action: 'fatal', error: { kind: 'gemini', geminiError: 'bad-key' } });
    expect(classifyClose(1008, 'API key not valid.')).toMatchObject({ action: 'fatal' });
    expect(classifyClose(1007, 'target_language_code is not a valid BCP-47 language code.')).toMatchObject({
      action: 'unavailable',
      error: { kind: 'live-unavailable' },
    });
    expect(classifyClose(1008, 'models/x is not found for API version v1beta')).toMatchObject({ action: 'unavailable' });
    expect(classifyClose(1008, 'Session closed due to client inactivity.')).toEqual({ action: 'retry' });
    expect(classifyClose(1006, '')).toEqual({ action: 'retry' });
    expect(classifyClose(1011, '429 RESOURCE_EXHAUSTED')).toEqual({ action: 'retry' });
  });
});

describe('PCM helpers', () => {
  it('round-trips base64, drops an odd trailing byte, and measures levels', () => {
    const samples = new Int16Array(4000).map((_, i) => ((i * 37) % 65536) - 32768);
    expect([...base64ToInt16(int16ToBase64(samples))]).toEqual([...samples]);
    expect(base64ToInt16(btoa('\x01\x02\x03')).length).toBe(1);
    expect(peakOf(new Int16Array([3, -900, 20]))).toBe(900);
    expect(Math.round(rmsOf(new Int16Array([3, -3, 3, -3])))).toBe(3);
  });
});

describe('transcript text', () => {
  it('removes the spaces the Live API puts between words of scripts that use none', () => {
    expect(cleanTranscript('こんにちは 。今日 は天気 が いい です')).toBe('こんにちは。今日は天気がいいです');
    expect(cleanTranscript('350円 です 。')).toBe('350円です。');
    expect(cleanTranscript('かかり ます か ?')).toBe('かかりますか?');
    expect(cleanTranscript('明日 の 午後 3 時')).toBe('明日の午後3時');
    expect(cleanTranscript('  Hello.  Today,  the weather ')).toBe('Hello. Today, the weather');
  });

  it('keeps spaces in scripts that use them', () => {
    expect(cleanTranscript('안녕 하세요 반갑습니다')).toBe('안녕 하세요 반갑습니다');
  });

  it('joins deltas and tells words from punctuation', () => {
    expect(appendDelta('Hello.', ' Today,')).toBe('Hello. Today,');
    expect(appendDelta('Hello.', 'Today')).toBe('Hello. Today');
    expect(appendDelta('こんにちは、', 'はじめまして。')).toBe('こんにちは、はじめまして。');
    expect(hasWords(' 。 ?')).toBe(false);
    expect(hasWords('3')).toBe(true);
  });
});

describe('silent-audio filtering', () => {
  const quiet = tone(6000, 40); // peak 40: what silent parts look like
  const loud = tone(6000, 9000);

  it('drops silent parts and leading and trailing silence', () => {
    const trimmer = new PhraseTrimmer();
    expect(trimmer.push(quiet)).toEqual([]);
    expect(trimmer.push(new Int16Array(6000))).toEqual([]);
    expect(trimmer.push(loud)).toEqual([loud]);
    expect(trimmer.push(quiet)).toEqual([]);
    expect(trimmer.push(quiet)).toEqual([]);
    expect(trimmer.push(quiet)).toEqual([]);
    expect(trimmer.push(quiet)).toEqual([]); // 1 s of silence: the phrase ended
    expect(trimmer.push(loud)).toEqual([loud]); // no leading silence carried over
  });

  it('keeps short pauses inside a phrase', () => {
    const trimmer = new PhraseTrimmer();
    trimmer.push(loud);
    expect(trimmer.push(quiet)).toEqual([]);
    expect(trimmer.push(quiet)).toEqual([]);
    expect(trimmer.push(loud)).toEqual([quiet, quiet, loud]);
  });
});

describe('speech-activity meter', () => {
  it('learns a steady noise floor and still hears speech over it', () => {
    const meter = new ActivityMeter();
    let t = 0;
    for (let i = 0; i < 100; i++) meter.push(tone(1600, (i % 2 ? 1 : -1) * 400), (t += 100)); // steady noise
    expect(meter.push(tone(1600, 400), (t += 100))).toBe(false);
    expect(meter.push(tone(1600, 3000), (t += 100))).toBe(true);
    expect(meter.quietFor(t + 600)).toBe(600);
  });

  it('calls digital silence quiet', () => {
    const meter = new ActivityMeter();
    expect(meter.push(new Int16Array(1600), 0)).toBe(false);
    expect(meter.quietFor(1000)).toBe(Number.POSITIVE_INFINITY);
  });
});
