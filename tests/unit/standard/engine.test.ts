import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationEngine, ConversationRow, EngineEvent, GeminiErrorKind, UtteranceTranslation } from '../../../src/contracts';
import { GeminiError, MicError } from '../../../src/contracts';
import { createStandardEngine, TIMEOUT_NOTICE, UTTERANCE_TIMEOUT_MS } from '../../../src/engines/standard';
import { MIC_ERROR_TEXT, GEMINI_ERROR_TEXT } from '../../../src/core/messages';
import { pcmOfWav, concatPcm, framesOf, silence, speechLike } from '../audio/helpers/signals';
import { deferred, harness, HOME, PARTNER, startOptions, type Harness } from './fakes';

let h: Harness;
let engine: ConversationEngine;

function build(options?: Parameters<typeof createStandardEngine>[1]) {
  engine = createStandardEngine(h.deps, options);
  engine.onEvent((event) => h.events.push(event));
  return engine;
}

/** Speech then a second of silence, so the VAD ends the utterance. */
function say(seconds = 1, seed = 1) {
  for (const frame of framesOf(concatPcm(silence(0.3), speechLike(seconds, { seed }), silence(1)))) h.mic.push(frame);
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const statuses = () => h.events.filter((e) => e.type === 'status').map((e) => (e as { status: string }).status);
const rows = () => h.events.filter((e): e is { type: 'row'; row: ConversationRow } => e.type === 'row').map((e) => e.row);
const notices = () => h.events.filter((e) => e.type === 'notice').map((e) => (e as { message: string }).message);
const errors = () => h.events.filter((e): e is Extract<EngineEvent, { type: 'error' }> => e.type === 'error').map((e) => e.error);

beforeEach(() => {
  vi.useFakeTimers();
  h = harness();
});
afterEach(async () => {
  await engine?.stop();
  vi.useRealTimers();
});

describe('start', () => {
  it('unlocks output, starts the microphone and takes the wake lock before its first await', () => {
    build();
    void engine.start(startOptions());
    expect(h.log).toEqual(['player.unlock', 'speech.unlock', 'mic.start', 'wakeLock.acquire']);
    expect(statuses()).toEqual(['starting']);
  });

  it('goes from starting to listening once the microphone runs', async () => {
    h.mic.next = 'pending';
    build();
    const started = engine.start(startOptions());
    await settle();
    expect(statuses()).toEqual(['starting']);
    h.mic.grant();
    await started;
    expect(statuses()).toEqual(['starting', 'listening']);
  });

  it('never rejects: a microphone refusal becomes an error event with plain words, and the run ends', async () => {
    h.mic.next = { reject: new MicError('permission-denied', 'NotAllowedError: denied') };
    build();
    await expect(engine.start(startOptions())).resolves.toBeUndefined();
    expect(errors()).toEqual([
      {
        kind: 'mic',
        micError: 'permission-denied',
        message: MIC_ERROR_TEXT['permission-denied'],
        detail: 'NotAllowedError: denied',
      },
    ]);
    // An error ends the run on its own: no `stopped` status after it.
    expect(h.events.at(-1)?.type).toBe('error');
    expect(h.wakeLock.held).toBe(false);
    expect(h.mic.listenerCount).toBe(0);
  });

  it('maps a raw DOMException from the microphone too', async () => {
    const raw = new Error('no mic');
    raw.name = 'NotFoundError';
    h.mic.next = { reject: raw };
    build();
    await engine.start(startOptions());
    expect(errors()[0]?.micError).toBe('no-device');
  });

  it('a second start while running is a no-op', async () => {
    build();
    await engine.start(startOptions());
    await engine.start(startOptions());
    expect(h.mic.starts).toBe(1);
  });
});

describe('utterances', () => {
  it('sends one WAV per utterance, shows one final row and speaks the translation in the target locale', async () => {
    h.gemini.respond = () => ({ isSpeech: true, detectedLanguage: 'en', transcript: ' Hello there ', translation: 'こんにちは' });
    build();
    await engine.start(startOptions());
    say(1.2);
    expect(h.gemini.calls).toHaveLength(1);
    const call = h.gemini.calls[0];
    expect(call?.options.direction).toBe('auto');
    expect(call?.options.withReading).toBe(false);
    expect(call?.options.partner).toBe(PARTNER);
    expect(call?.options.signal).toBeInstanceOf(AbortSignal);
    // A 16 kHz mono WAV holding the speech plus pre-roll and padding.
    const wav = call?.wav ?? new Uint8Array();
    const view = new DataView(wav.buffer, wav.byteOffset);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint16(22, true)).toBe(1);
    const seconds = pcmOfWav(wav).length / 16000;
    expect(seconds).toBeGreaterThan(1.2);
    expect(seconds).toBeLessThan(1.8);

    await settle();
    const [row] = rows();
    expect(row).toMatchObject({
      sourceLanguage: 'en',
      targetLanguage: 'ja',
      original: 'Hello there',
      translation: 'こんにちは',
      final: true,
    });
    expect(h.speech.spoken.map((s) => [s.text, s.locale])).toEqual([['こんにちは', PARTNER.speechLocale]]);
    expect(statuses()).toEqual(['starting', 'listening', 'translating', 'speaking']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(statuses().at(-1)).toBe('listening');
  });

  it('translates partner-language speech into the home language and speaks it with the home locale', async () => {
    h.gemini.respond = () => ({ isSpeech: true, detectedLanguage: 'ja', transcript: 'こんにちは', translation: 'Hello' });
    build();
    await engine.start(startOptions());
    say();
    await settle();
    expect(rows()[0]).toMatchObject({ sourceLanguage: 'ja', targetLanguage: 'en' });
    expect(h.speech.spoken[0]?.locale).toBe(HOME.speechLocale);
  });

  it('handles utterances strictly in order, one call at a time, and keeps the microphone open meanwhile', async () => {
    const answers = [deferred<UtteranceTranslation>(), deferred<UtteranceTranslation>()];
    h.gemini.respond = (_call, index) => answers[index]?.promise ?? Promise.reject(new Error('extra'));
    h.speech.audible = false;
    build();
    await engine.start(startOptions());
    say(1, 1);
    say(1, 2);
    expect(h.gemini.calls).toHaveLength(1);
    expect(h.mic.stops).toBe(0);
    answers[0]?.resolve({ isSpeech: true, detectedLanguage: 'en', transcript: 'one', translation: '一' });
    await settle();
    expect(h.gemini.calls).toHaveLength(2);
    answers[1]?.resolve({ isSpeech: true, detectedLanguage: 'ja', transcript: '二', translation: 'two' });
    await settle();
    expect(rows().map((r) => r.original)).toEqual(['one', '二']);
    expect(new Set(rows().map((r) => r.id)).size).toBe(2);
  });

  it('dates each row from when its utterance began', async () => {
    vi.setSystemTime(1_000_000);
    build();
    await engine.start(startOptions());
    say(1);
    await settle();
    const at = rows()[0]?.at ?? 0;
    // Utterance length 1.0 s speech + 0.3 s pre-roll + 0.2 s padding, emitted "now".
    expect(1_000_000 - at).toBeGreaterThan(1300);
    expect(1_000_000 - at).toBeLessThan(1700);
  });

  it('shows no row when the model hears no speech or an empty transcript', async () => {
    const answers = [
      { isSpeech: false, detectedLanguage: 'en', transcript: '', translation: '' },
      { isSpeech: true, detectedLanguage: 'en', transcript: '   ', translation: '' },
    ];
    h.gemini.respond = (_c, i) => answers[i] ?? answers[0]!;
    build();
    await engine.start(startOptions());
    say(1, 1);
    await settle();
    say(1, 2);
    await settle();
    expect(rows()).toHaveLength(0);
    expect(h.speech.spoken).toHaveLength(0);
    expect(notices()).toHaveLength(0);
  });

  it('gives a short notice and no row for a language outside the pair', async () => {
    h.gemini.respond = () => ({ isSpeech: true, detectedLanguage: 'other', transcript: 'Bonjour', translation: 'Hello' });
    build();
    await engine.start(startOptions());
    say();
    await settle();
    expect(rows()).toHaveLength(0);
    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toContain('English');
  });

  it('accepts a detected language with a region tag', async () => {
    h.gemini.respond = () => ({ isSpeech: true, detectedLanguage: 'ja-JP', transcript: 'はい', translation: 'Yes' });
    build();
    await engine.start(startOptions());
    say();
    await settle();
    expect(rows()[0]?.sourceLanguage).toBe('ja');
  });

  it('endTurn sends what has been heard without waiting for the silence', async () => {
    build();
    await engine.start(startOptions());
    for (const frame of framesOf(concatPcm(silence(0.3), speechLike(1.5)))) h.mic.push(frame);
    expect(h.gemini.calls).toHaveLength(0);
    engine.endTurn();
    expect(h.gemini.calls).toHaveLength(1);
  });
});

describe('direction and speech settings', () => {
  it('passes a forced direction to the service, from the next utterance on', async () => {
    h.speech.audible = false;
    build();
    await engine.start(startOptions());
    say(1, 1);
    await settle();
    engine.setDirection('to-partner');
    say(1, 2);
    await settle();
    expect(h.gemini.calls.map((c) => c.options.direction)).toEqual(['auto', 'to-partner']);
  });

  it('with direction to-home only shows partner-to-home rows', async () => {
    const answers = [
      { isSpeech: true, detectedLanguage: 'en', transcript: 'Hello', translation: 'こんにちは' },
      { isSpeech: true, detectedLanguage: 'ja', transcript: 'はい', translation: 'Yes' },
    ];
    h.gemini.respond = (_c, i) => answers[i] ?? answers[0]!;
    h.speech.audible = false;
    build();
    await engine.start(startOptions({ direction: 'to-home' }));
    say(1, 1);
    await settle();
    say(1, 2);
    await settle();
    expect(h.gemini.calls.every((c) => c.options.direction === 'to-home')).toBe(true);
    expect(rows().map((r) => [r.sourceLanguage, r.targetLanguage])).toEqual([['ja', 'en']]);
  });

  it('Listen mode always asks for to-home, shows only partner-to-home rows, and never waits for speech', async () => {
    const answers = [
      { isSpeech: true, detectedLanguage: 'ja', transcript: 'まもなく', translation: 'Arriving shortly' },
      { isSpeech: true, detectedLanguage: 'en', transcript: 'Hello', translation: 'こんにちは' },
      { isSpeech: true, detectedLanguage: 'ja', transcript: '次は', translation: 'Next is' },
    ];
    h.gemini.respond = (_c, i) => answers[i] ?? answers[0]!;
    h.speech.durationMs = () => 60_000;
    build();
    await engine.start(startOptions({ mode: 'listen', direction: 'auto' }));
    say(1, 1);
    await settle();
    // Speech of the first caption is playing; the gate stays open (D-008) and captions continue.
    expect(h.speech.speaking).toBe(true);
    expect(h.gate.blocked).toBe(false);
    say(1, 2);
    await settle();
    say(1, 3);
    await settle();
    expect(h.gemini.calls.map((c) => c.options.direction)).toEqual(['to-home', 'to-home', 'to-home']);
    expect(rows().map((r) => r.original)).toEqual(['まもなく', '次は']);
    expect(statuses()).not.toContain('speaking');
  });

  it('speech output off: rows without speech; turning it off cancels current speech', async () => {
    h.speech.durationMs = () => 10_000;
    build();
    await engine.start(startOptions());
    say(1, 1);
    await settle();
    expect(h.speech.speaking).toBe(true);
    engine.setSpeechOutput(false);
    expect(h.speech.speaking).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    say(1, 2);
    await settle();
    expect(rows()).toHaveLength(2);
    expect(h.speech.spoken).toHaveLength(1);
    engine.setSpeechOutput(true);
    await vi.advanceTimersByTimeAsync(1000);
    say(1, 3);
    await settle();
    expect(h.speech.spoken).toHaveLength(2);
  });

  it('starting with speech output off never speaks', async () => {
    build();
    await engine.start(startOptions({ speechOutput: false }));
    say();
    await settle();
    expect(rows()).toHaveLength(1);
    expect(h.speech.spoken).toHaveLength(0);
  });
});

describe('failures', () => {
  it.each<GeminiErrorKind>(['network', 'rate-limit', 'bad-response', 'blocked', 'unknown'])(
    'one %s failure gives a notice and the engine keeps listening',
    async (kind) => {
      let first = true;
      h.gemini.respond = () => {
        if (first) {
          first = false;
          throw new GeminiError(kind, `simulated ${kind}`);
        }
        return { isSpeech: true, detectedLanguage: 'en', transcript: 'Again', translation: 'もう一度' };
      };
      h.speech.audible = false;
      build();
      await engine.start(startOptions());
      say(1, 1);
      await settle();
      expect(notices()).toHaveLength(1);
      expect(notices()[0]).toContain(GEMINI_ERROR_TEXT[kind]);
      expect(errors()).toHaveLength(0);
      expect(statuses().at(-1)).toBe('listening');
      say(1, 2);
      await settle();
      expect(rows()).toHaveLength(1);
    },
  );

  it('treats an unexpected exception as a one-off failure', async () => {
    let first = true;
    h.gemini.respond = () => {
      if (first) {
        first = false;
        throw new TypeError('bug');
      }
      return { isSpeech: true, detectedLanguage: 'en', transcript: 'Hi', translation: 'やあ' };
    };
    h.speech.audible = false;
    build();
    await engine.start(startOptions());
    say(1, 1);
    await settle();
    say(1, 2);
    await settle();
    expect(notices()).toHaveLength(1);
    expect(rows()).toHaveLength(1);
  });

  it.each<GeminiErrorKind>(['bad-key', 'quota', 'no-key', 'model-unavailable', 'offline'])(
    '%s ends the run with a gemini error event, and nothing follows it',
    async (kind) => {
      h.gemini.respond = () => {
        throw new GeminiError(kind, `simulated ${kind}`);
      };
      build();
      await engine.start(startOptions());
      say(1, 1);
      await settle();
      expect(errors()).toEqual([
        { kind: 'gemini', geminiError: kind, message: GEMINI_ERROR_TEXT[kind], detail: `simulated ${kind}` },
      ]);
      expect(h.mic.stops).toBe(1);
      expect(h.wakeLock.held).toBe(false);
      const count = h.events.length;
      say(1, 2);
      await settle();
      await engine.stop();
      expect(h.events.length).toBe(count);
      expect(h.gemini.calls).toHaveLength(1);
    },
  );

  it('a microphone that dies after start gives a mic error event, and the run ends', async () => {
    build();
    await engine.start(startOptions());
    h.mic.fail(new MicError('interrupted', 'track ended'));
    expect(errors()).toEqual([
      { kind: 'mic', micError: 'interrupted', message: MIC_ERROR_TEXT.interrupted, detail: 'track ended' },
    ]);
    expect(h.mic.stops).toBe(1);
    const count = h.events.length;
    say();
    await settle();
    expect(h.events.length).toBe(count);
  });
});

describe('stop', () => {
  it('stops the microphone and flushes the player before it returns its promise', async () => {
    build();
    await engine.start(startOptions());
    h.log.length = 0;
    const stopped = engine.stop();
    // Nothing awaited yet: the shared parts are already released.
    expect(h.log.slice(0, 2)).toEqual(['mic.stop', 'player.flush']);
    expect(h.log).toContain('speech.cancel');
    expect(h.log).toContain('wakeLock.release');
    await stopped;
  });

  it('emits stopped once, cancels speech, aborts the call in flight, resets the gate, and is idempotent', async () => {
    const answer = deferred<UtteranceTranslation>();
    h.gemini.respond = () => answer.promise;
    build();
    await engine.start(startOptions());
    say();
    const signal = h.gemini.calls[0]?.options.signal;
    h.gate.setPlaying('speech', true);
    await engine.stop();
    expect(signal?.aborted).toBe(true);
    expect(h.gate.blocked).toBe(false);
    expect(statuses().at(-1)).toBe('stopped');
    const count = h.events.length;
    await engine.stop();
    // A late answer to the aborted call changes nothing.
    answer.resolve({ isSpeech: true, detectedLanguage: 'en', transcript: 'late', translation: '遅い' });
    await settle();
    h.mic.push(new Int16Array(1600));
    expect(h.events.length).toBe(count);
    expect(statuses().filter((s) => s === 'stopped')).toHaveLength(1);
    expect(h.mic.stops).toBe(1);
  });

  it('stop while the microphone is still starting: no listening status ever arrives', async () => {
    h.mic.next = 'pending';
    build();
    const started = engine.start(startOptions());
    await engine.stop();
    h.mic.grant();
    await started;
    expect(statuses()).toEqual(['starting', 'stopped']);
  });

  it('restarts after stop, with a fresh run', async () => {
    h.speech.audible = false;
    build();
    await engine.start(startOptions());
    say(1, 1);
    await settle();
    await engine.stop();
    await engine.start(startOptions({ direction: 'to-partner' }));
    say(1, 2);
    await settle();
    expect(h.mic.starts).toBe(2);
    expect(rows()).toHaveLength(2);
    expect(h.gemini.calls.map((c) => c.options.direction)).toEqual(['auto', 'to-partner']);
    expect(statuses()).toEqual([
      'starting',
      'listening',
      'translating',
      'listening',
      'stopped',
      'starting',
      'listening',
      'translating',
      'listening',
    ]);
  });

  it('does not touch the shared microphone again after stop (a new engine may own it by then)', async () => {
    build();
    await engine.start(startOptions());
    await engine.stop();
    const stops = h.mic.stops;
    // The next engine starts in the next tap; this one must stay out of its way.
    const next = createStandardEngine(h.deps);
    await next.start(startOptions());
    h.mic.fail(new MicError('interrupted', 'x'));
    await settle();
    expect(h.mic.stops).toBe(stops + 1); // only the new engine reacted
    await next.stop();
  });
});

describe('half-duplex wiring', () => {
  it('reports its speech and any PCM playback to the gate in two-way mode', async () => {
    h.speech.durationMs = () => 1000;
    build();
    await engine.start(startOptions());
    say();
    await settle();
    expect(h.speech.speaking).toBe(true);
    expect(h.gate.blocked).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.gate.blocked).toBe(true); // tail
    await vi.advanceTimersByTimeAsync(500);
    expect(h.gate.blocked).toBe(false);
    h.player.setPlaying(true);
    expect(h.gate.blocked).toBe(true);
  });

  it('drops frames while the gate is blocked and discards a partial utterance', async () => {
    build();
    await engine.start(startOptions());
    for (const frame of framesOf(concatPcm(silence(0.3), speechLike(1.5)))) h.mic.push(frame);
    h.gate.setPlaying('pcm', true);
    for (const frame of framesOf(speechLike(1))) h.mic.push(frame);
    h.gate.setPlaying('pcm', false);
    await vi.advanceTimersByTimeAsync(600);
    for (const frame of framesOf(silence(1.5))) h.mic.push(frame);
    engine.endTurn();
    expect(h.gemini.calls).toHaveLength(0);
  });

  it('endTurn does nothing while the gate is blocked', async () => {
    build();
    await engine.start(startOptions());
    for (const frame of framesOf(concatPcm(silence(0.3), speechLike(1.5)))) h.mic.push(frame);
    h.gate.setPlaying('speech', true);
    engine.endTurn();
    expect(h.gemini.calls).toHaveLength(0);
  });
});

describe('A-06: no voice for the language about to be spoken', () => {
  const NO_JAPANESE = `No ${PARTNER.name} voice is installed on this device, so translations are shown but not spoken.`;

  it('says so once per run and language, only when a translation is ready to be spoken', async () => {
    h.speech.voices = new Set(['en-US']);
    h.speech.audible = false;
    const answers = [
      { isSpeech: true, detectedLanguage: 'en', transcript: 'Hello', translation: 'こんにちは' },
      { isSpeech: true, detectedLanguage: 'en', transcript: 'Thanks', translation: 'ありがとう' },
      { isSpeech: true, detectedLanguage: 'ja', transcript: 'はい', translation: 'Yes' },
    ];
    h.gemini.respond = (_c, i) => answers[i] ?? answers[0]!;
    build();
    await engine.start(startOptions());
    // Voices load asynchronously: nothing is said before there is something to speak.
    expect(notices()).toEqual([]);
    say(1, 1);
    await settle();
    say(1, 2);
    await settle();
    say(1, 3);
    await settle();
    expect(rows()).toHaveLength(3);
    expect(notices()).toEqual([NO_JAPANESE]);
  });

  it('says nothing when the voice has loaded by the time the first translation is spoken', async () => {
    h.speech.voices = new Set();
    h.speech.audible = false;
    build();
    await engine.start(startOptions());
    h.speech.voices = new Set(['en-US', 'ja-JP']); // voiceschanged arrived
    say();
    await settle();
    expect(rows()).toHaveLength(1);
    expect(notices()).toEqual([]);
  });

  it('says nothing when speech output is off', async () => {
    h.speech.voices = new Set();
    build();
    await engine.start(startOptions({ speechOutput: false }));
    say();
    await settle();
    expect(notices()).toEqual([]);
  });

  it('tells Listen mode about the home language voice, and tells a new run again', async () => {
    h.speech.voices = new Set(['ja-JP']);
    h.speech.audible = false;
    h.gemini.respond = () => ({ isSpeech: true, detectedLanguage: 'ja', transcript: 'まもなく', translation: 'Arriving shortly' });
    build();
    await engine.start(startOptions({ mode: 'listen' }));
    say(1, 1);
    await settle();
    const noEnglish = `No ${HOME.name} voice is installed on this device, so translations are shown but not spoken.`;
    expect(notices()).toEqual([noEnglish]);
    await engine.stop();
    await engine.start(startOptions({ mode: 'listen' }));
    say(1, 2);
    await settle();
    expect(notices()).toEqual([noEnglish, noEnglish]);
  });
});

describe('A-02: a stalled request', () => {
  it('is skipped after 20 s with a notice, its call aborted, and the next utterance goes ahead', async () => {
    let calls = 0;
    h.gemini.respond = () => {
      calls++;
      if (calls === 1) return new Promise<UtteranceTranslation>(() => undefined); // never answers
      return { isSpeech: true, detectedLanguage: 'en', transcript: 'Second', translation: '二番目' };
    };
    h.speech.audible = false;
    build();
    await engine.start(startOptions());
    say(1, 1);
    say(1, 2); // queued behind the stalled one
    expect(h.gemini.calls).toHaveLength(1);
    const signal = h.gemini.calls[0]?.options.signal;
    await vi.advanceTimersByTimeAsync(UTTERANCE_TIMEOUT_MS - 1);
    expect(notices()).toEqual([]);
    expect(statuses().at(-1)).toBe('translating');
    await vi.advanceTimersByTimeAsync(1);
    expect(notices()).toEqual([TIMEOUT_NOTICE]);
    expect(signal?.aborted).toBe(true);
    expect(errors()).toEqual([]);
    expect(h.gemini.calls).toHaveLength(2);
    await settle();
    expect(rows().map((r) => r.original)).toEqual(['Second']);
    expect(statuses().at(-1)).toBe('listening');
  });

  it('an answer just inside the deadline still gives a row', async () => {
    const answer = deferred<UtteranceTranslation>();
    h.gemini.respond = () => answer.promise;
    h.speech.audible = false;
    build();
    await engine.start(startOptions());
    say();
    await vi.advanceTimersByTimeAsync(UTTERANCE_TIMEOUT_MS - 100);
    answer.resolve({ isSpeech: true, detectedLanguage: 'en', transcript: 'Slow', translation: '遅い' });
    await settle();
    await vi.advanceTimersByTimeAsync(1000);
    expect(rows()).toHaveLength(1);
    expect(notices()).toEqual([]);
  });

  it('a late answer after the deadline changes nothing', async () => {
    const answer = deferred<UtteranceTranslation>();
    h.gemini.respond = () => answer.promise;
    build();
    await engine.start(startOptions());
    say();
    await vi.advanceTimersByTimeAsync(UTTERANCE_TIMEOUT_MS);
    answer.resolve({ isSpeech: true, detectedLanguage: 'en', transcript: 'Too late', translation: '遅すぎ' });
    await settle();
    expect(rows()).toHaveLength(0);
    expect(notices()).toEqual([TIMEOUT_NOTICE]);
  });

  it('takes its deadline from the options', async () => {
    h.gemini.respond = () => new Promise<UtteranceTranslation>(() => undefined);
    build({ utteranceTimeoutMs: 5000 });
    await engine.start(startOptions());
    say();
    await vi.advanceTimersByTimeAsync(5000);
    expect(notices()).toEqual([TIMEOUT_NOTICE]);
  });

  it('stop during a stalled request ends at once, with no notice', async () => {
    h.gemini.respond = () => new Promise<UtteranceTranslation>(() => undefined);
    build();
    await engine.start(startOptions());
    say();
    await engine.stop();
    await vi.advanceTimersByTimeAsync(UTTERANCE_TIMEOUT_MS * 2);
    expect(notices()).toEqual([]);
    expect(statuses().at(-1)).toBe('stopped');
  });
});
