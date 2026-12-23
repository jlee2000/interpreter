import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSpeechOutput, pickVoice, SPEECH_GUARDS } from '../../../src/audio';
import { FakeSynth, FakeUtterance, voice } from './fakes';

function setup(voices = [voice('en-US', 'Samantha', { isDefault: true }), voice('ja-JP', 'Kyoko')]) {
  const synth = new FakeSynth();
  synth.voices = voices;
  const speech = createSpeechOutput({
    synth: synth as unknown as SpeechSynthesis,
    createUtterance: (text) => new FakeUtterance(text) as unknown as SpeechSynthesisUtterance,
  });
  const changes: boolean[] = [];
  speech.onSpeakingChange((s) => changes.push(s));
  return { synth, speech, changes };
}

const settled = (promise: Promise<void>) => {
  let done = false;
  void promise.then(() => (done = true));
  return () => done;
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('pickVoice', () => {
  const voices = [
    voice('ja-JP', 'Remote ja', { local: false }),
    voice('ja-JP', 'Kyoko'),
    voice('ja', 'Plain ja'),
    voice('en-GB', 'Daniel'),
    voice('en_US', 'Underscore US'),
  ];

  it('prefers an exact language-region match, and a local voice among them', () => {
    expect(pickVoice(voices, 'ja-JP')?.name).toBe('Kyoko');
  });
  it('accepts underscores and any case', () => {
    expect(pickVoice(voices, 'EN-us')?.name).toBe('Underscore US');
  });
  it('falls back to the language alone', () => {
    expect(['Daniel', 'Underscore US']).toContain(pickVoice(voices, 'en-AU')?.name);
    expect(pickVoice([voice('ko-KR', 'Yuna')], 'ko')?.name).toBe('Yuna');
  });
  it('returns null when no voice speaks the language', () => {
    expect(pickVoice(voices, 'ko-KR')).toBeNull();
    expect(pickVoice([], 'ja-JP')).toBeNull();
  });
});

describe('speech output', () => {
  it('speaks with the right voice and is speaking exactly until the end event', async () => {
    const { synth, speech, changes } = setup();
    const done = settled(speech.speak('こんにちは', 'ja-JP'));
    expect(speech.speaking).toBe(true);
    const utterance = synth.spoken[0];
    expect(utterance?.text).toBe('こんにちは');
    expect(utterance?.voice?.name).toBe('Kyoko');
    expect(utterance?.lang).toBe('ja-JP');
    await vi.advanceTimersByTimeAsync(1000);
    expect(done()).toBe(false);
    synth.finishCurrent();
    await vi.advanceTimersByTimeAsync(0);
    expect(done()).toBe(true);
    expect(speech.speaking).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('resolves at once, without speaking, when the loaded voices have none for the language', async () => {
    const { synth, speech, changes } = setup([voice('en-US', 'Samantha')]);
    expect(speech.hasVoice('ja-JP')).toBe(false);
    expect(speech.hasVoice('en-US')).toBe(true);
    await speech.speak('こんにちは', 'ja-JP');
    expect(synth.spoken).toHaveLength(0);
    expect(changes).toEqual([]);
  });

  it('follows voices that load later (voiceschanged)', () => {
    const { synth, speech } = setup([]);
    expect(speech.hasVoice('ja-JP')).toBe(false);
    synth.setVoices([voice('ja-JP', 'Kyoko')]);
    expect(speech.hasVoice('ja-JP')).toBe(true);
  });

  it('still speaks, by language tag, while no voice list has loaded at all', () => {
    const { synth, speech } = setup([]);
    void speech.speak('Hello', 'en-US');
    expect(synth.spoken[0]?.lang).toBe('en-US');
    expect(synth.spoken[0]?.voice).toBeNull();
  });

  it('resolves through the watchdog when an utterance never ends', async () => {
    const { synth, speech, changes } = setup();
    synth.behaviour = 'no-end';
    const text = 'Hello there';
    const done = settled(speech.speak(text, 'en-US'));
    // The engine keeps claiming to speak, so only the length-based watchdog can end it.
    const limit = SPEECH_GUARDS.baseMs + SPEECH_GUARDS.perCharMs * text.length;
    await vi.advanceTimersByTimeAsync(limit - 1);
    expect(done()).toBe(false);
    expect(speech.speaking).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(done()).toBe(true);
    expect(speech.speaking).toBe(false);
    expect(synth.cancels).toBe(1);
    expect(changes).toEqual([true, false]);
  });

  it('gives up on an utterance that never starts', async () => {
    const { synth, speech } = setup();
    synth.behaviour = 'silent';
    const done = settled(speech.speak('Hello', 'en-US'));
    await vi.advanceTimersByTimeAsync(SPEECH_GUARDS.startTimeoutMs);
    expect(done()).toBe(true);
    expect(speech.speaking).toBe(false);
  });

  it('notices a missing end event when the engine has gone quiet', async () => {
    const { synth, speech } = setup();
    const done = settled(speech.speak('A long sentence that would take a while', 'en-US'));
    await vi.advanceTimersByTimeAsync(500);
    synth.dropCurrentSilently();
    await vi.advanceTimersByTimeAsync(SPEECH_GUARDS.pollMs * SPEECH_GUARDS.quietPolls + 1);
    expect(done()).toBe(true);
    expect(speech.speaking).toBe(false);
  });

  it('cancel stops at once and resolves the pending speak', async () => {
    const { synth, speech, changes } = setup();
    const done = settled(speech.speak('Hello', 'en-US'));
    speech.cancel();
    await vi.advanceTimersByTimeAsync(0);
    expect(done()).toBe(true);
    expect(speech.speaking).toBe(false);
    expect(synth.cancels).toBe(1);
    expect(changes).toEqual([true, false]);
  });

  it('cancels a queue stuck with something else before speaking, then speaks a moment later', async () => {
    const { synth, speech } = setup();
    synth.speak(new FakeUtterance('left over'));
    expect(synth.speaking).toBe(true);
    void speech.speak('Hello', 'en-US');
    expect(synth.cancels).toBe(1);
    expect(speech.speaking).toBe(true);
    expect(synth.spoken).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(SPEECH_GUARDS.afterCancelMs);
    expect(synth.spoken[1]?.text).toBe('Hello');
  });

  it('a new speak replaces the current one without a false blip in speaking', async () => {
    const { synth, speech, changes } = setup();
    const first = settled(speech.speak('One', 'en-US'));
    const second = settled(speech.speak('Two', 'en-US'));
    await vi.advanceTimersByTimeAsync(0);
    expect(first()).toBe(true);
    expect(second()).toBe(false);
    expect(changes).toEqual([true]);
    await vi.advanceTimersByTimeAsync(SPEECH_GUARDS.afterCancelMs);
    expect(synth.spoken.at(-1)?.text).toBe('Two');
    synth.finishCurrent();
    await vi.advanceTimersByTimeAsync(0);
    expect(second()).toBe(true);
    expect(changes).toEqual([true, false]);
  });

  it('unlock speaks one silent utterance, and does not count as speaking', () => {
    const { synth, speech, changes } = setup();
    speech.unlock();
    expect(synth.spoken).toHaveLength(1);
    expect(synth.spoken[0]?.volume).toBe(0);
    expect(synth.spoken[0]?.text.trim()).toBe('');
    expect(speech.speaking).toBe(false);
    // A second tap while the primer is still queued adds nothing.
    speech.unlock();
    expect(synth.spoken).toHaveLength(1);
    // Speaking right after unlock does not cancel the primer: it queues behind it.
    void speech.speak('Hello', 'en-US');
    expect(synth.cancels).toBe(0);
    expect(synth.spoken[1]?.text).toBe('Hello');
    expect(changes).toEqual([true]);
  });

  it('never rejects: no synthesis at all, empty text, or a throwing engine', async () => {
    const none = createSpeechOutput({ synth: null });
    none.unlock();
    expect(none.hasVoice('en-US')).toBe(false);
    await expect(none.speak('Hello', 'en-US')).resolves.toBeUndefined();

    const { synth, speech } = setup();
    await expect(speech.speak('   ', 'en-US')).resolves.toBeUndefined();
    expect(synth.spoken).toHaveLength(0);

    synth.speak = () => {
      throw new Error('boom');
    };
    await expect(speech.speak('Hello', 'en-US')).resolves.toBeUndefined();
    expect(speech.speaking).toBe(false);
  });
});
