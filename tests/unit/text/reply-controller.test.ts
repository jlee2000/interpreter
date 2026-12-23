import { afterEach, describe, expect, it, vi } from 'vitest';
import { GeminiError } from '../../../src/contracts';
import { partnerByCode } from '../../../src/config/languages';
import { GEMINI_ERROR_TEXT } from '../../../src/core/messages';
import { createTextHistory } from '../../../src/features/text/history';
import { COPIED_MS, createReplyController, type ReplyDeps } from '../../../src/features/text/reply-controller';
import { createFakeGemini, createMemoryHistory, JA, SAMPLE_READ } from './fakes';

const tick = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

function setup(overrides: Partial<ReplyDeps> = {}) {
  const fake = createFakeGemini();
  const store = createMemoryHistory();
  const history = createTextHistory({ store });
  let online = true;
  let partner = JA;
  const controller = createReplyController({
    gemini: () => fake.service,
    partner: () => partner,
    online: () => online,
    history,
    initialRegister: 'polite',
    initialShowReading: false,
    ...overrides,
  });
  const state = () => controller.store.get();
  return {
    fake,
    store,
    history,
    controller,
    state,
    setOnline: (value: boolean) => (online = value),
    setPartner: (code: string) => (partner = partnerByCode(code)),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('reply controller', () => {
  it('shows the reply before the back-translation, which gets only the reply text and partner', async () => {
    const { fake, controller, state } = setup();
    controller.setEnglish('  Sounds good, see you at 8  ');
    const done = controller.submit();
    expect(state().busy).toBe(true);
    expect(fake.service.writeReply).toHaveBeenCalledWith('Sounds good, see you at 8', {
      partner: JA,
      register: 'polite',
      signal: expect.any(AbortSignal),
    });
    fake.resolve('writeReply', 'いいね、8時に会おう');
    await done;
    expect(state().busy).toBe(false);
    expect(state().result?.main.text).toBe('いいね、8時に会おう');
    expect(state().result?.main.back.status).toBe('loading');
    // Exactly two arguments: the partner-language text, and an options object with the partner only.
    expect(fake.service.backTranslate).toHaveBeenCalledTimes(1);
    expect(fake.service.backTranslate.mock.calls[0]).toEqual(['いいね、8時に会おう', { partner: JA }]);
    expect(Object.keys(fake.service.backTranslate.mock.calls[0]![1])).toEqual(['partner']);
    fake.resolve('backTranslate', 'Nice, let us meet at 8.');
    await tick();
    expect(state().result?.main.back).toEqual({ status: 'done', value: 'Nice, let us meet at 8.' });
  });

  it('ignores a late writeReply response for an older request', async () => {
    const { fake, controller, state } = setup();
    fake.control.ignoreAbort = true;
    controller.setEnglish('first');
    const first = controller.submit();
    controller.cancel();
    controller.setEnglish('second');
    const second = controller.submit();
    fake.resolve('writeReply', '二番目', 1);
    await second;
    expect(state().result?.main.text).toBe('二番目');
    fake.resolve('writeReply', '一番目', 0);
    await first;
    expect(state().result?.main.text).toBe('二番目');
    expect(state().result?.english).toBe('second');
  });

  it('ignores a late back-translation for a reply that has been replaced', async () => {
    const { fake, controller, state } = setup();
    controller.setEnglish('one');
    const a = controller.submit();
    fake.resolve('writeReply', 'ひとつ');
    await a;
    controller.setEnglish('two');
    const b = controller.submit();
    fake.resolve('writeReply', 'ふたつ');
    await b;
    fake.resolve('backTranslate', 'Two', 1);
    fake.resolve('backTranslate', 'One (late)', 0);
    await tick();
    expect(state().result?.main.text).toBe('ふたつ');
    expect(state().result?.main.back).toEqual({ status: 'done', value: 'Two' });
  });

  it('ignores alternatives that arrive after a new reply', async () => {
    const { fake, controller, state } = setup();
    fake.control.ignoreAbort = true;
    fake.auto.backTranslate = (text) => `back:${text}`;
    controller.setEnglish('one');
    const a = controller.submit();
    fake.resolve('writeReply', 'ひとつ');
    await a;
    const alternatives = controller.requestAlternatives();
    const b = controller.submit();
    fake.resolve('writeReply', 'ふたつ');
    await b;
    fake.resolve('replyAlternatives', ['old A', 'old B']);
    await alternatives;
    expect(state().result?.main.text).toBe('ふたつ');
    expect(state().result?.alternatives).toEqual([]);
  });

  it('passes the register and the thread to writeReply and replyAlternatives', async () => {
    const { fake, controller } = setup();
    fake.auto.backTranslate = () => 'back';
    controller.setContext({ messages: SAMPLE_READ.messages, sessionId: null });
    controller.setRegister('formal');
    controller.setEnglish('Thank you for yesterday');
    const done = controller.submit();
    expect(fake.service.writeReply).toHaveBeenCalledWith('Thank you for yesterday', {
      partner: JA,
      register: 'formal',
      thread: SAMPLE_READ.messages,
      signal: expect.any(AbortSignal),
    });
    fake.resolve('writeReply', '昨日はありがとうございました');
    await done;
    const alts = controller.requestAlternatives();
    expect(fake.service.replyAlternatives).toHaveBeenCalledWith(
      'Thank you for yesterday',
      '昨日はありがとうございました',
      { partner: JA, register: 'formal', thread: SAMPLE_READ.messages, signal: expect.any(AbortSignal) },
    );
    fake.resolve('replyAlternatives', ['A', 'B']);
    await alts;
  });

  it('lists alternatives with their own back-translations and promotes one', async () => {
    const { fake, controller, state, store, history } = setup();
    controller.setEnglish('Okay');
    const done = controller.submit();
    fake.resolve('writeReply', '了解');
    await done;
    fake.resolve('backTranslate', 'Roger');
    const alts = controller.requestAlternatives();
    expect(state().result?.alternativesBusy).toBe(true);
    fake.resolve('replyAlternatives', ['わかった', 'オッケー']);
    await alts;
    const list = state().result!.alternatives;
    expect(list.map((v) => v.text)).toEqual(['わかった', 'オッケー']);
    expect(fake.service.backTranslate).toHaveBeenCalledWith('わかった', { partner: JA });
    expect(fake.service.backTranslate).toHaveBeenCalledWith('オッケー', { partner: JA });
    fake.resolve('backTranslate', 'Got it');
    await tick();

    controller.promote(list[0]!.key);
    const promoted = state().result!;
    expect(promoted.main.text).toBe('わかった');
    expect(promoted.main.back).toEqual({ status: 'done', value: 'Got it' });
    expect(promoted.alternatives.map((v) => v.text)).toEqual(['了解', 'オッケー']);
    await history.flush();
    const saved = [...store.sessions.values()][0]!;
    expect(saved.entries[0]).toEqual({
      type: 'reply',
      english: 'Okay',
      reply: 'わかった',
      register: 'polite',
      backTranslation: 'Got it',
    });
  });

  it('turning readings on fetches the reading once; it is skipped for a partner without one', async () => {
    const { fake, controller, state, store, history } = setup();
    fake.auto.backTranslate = () => 'Thanks';
    controller.setEnglish('Thanks');
    const done = controller.submit();
    fake.resolve('writeReply', 'ありがとう');
    await done;
    expect(fake.service.reading).not.toHaveBeenCalled();
    controller.setShowReading(true);
    expect(fake.service.reading).toHaveBeenCalledWith('ありがとう', { partner: JA });
    controller.setShowReading(false);
    controller.setShowReading(true);
    expect(fake.service.reading).toHaveBeenCalledTimes(1);
    fake.resolve('reading', 'arigatō');
    await tick();
    expect(state().result?.main.reading).toEqual({ status: 'done', value: 'arigatō' });
    await history.flush();
    expect([...store.sessions.values()][0]!.entries[0]).toMatchObject({ backTranslation: 'Thanks', reading: 'arigatō' });
  });

  it('fetches the reading with the reply when readings start on', async () => {
    const { fake, controller } = setup({ initialShowReading: true });
    controller.setEnglish('Hi');
    const done = controller.submit();
    fake.resolve('writeReply', 'やあ');
    await done;
    expect(fake.service.reading).toHaveBeenCalledWith('やあ', { partner: JA });
  });

  it('a failed back-translation can be retried', async () => {
    const { fake, controller, state } = setup();
    controller.setEnglish('Hi');
    const done = controller.submit();
    fake.resolve('writeReply', 'やあ');
    await done;
    fake.reject('backTranslate', new GeminiError('network', 'down'));
    await tick();
    expect(state().result?.main.back).toEqual({
      status: 'error',
      error: { kind: 'network', message: GEMINI_ERROR_TEXT.network },
    });
    controller.retryBack(state().result!.main.key);
    expect(fake.service.backTranslate).toHaveBeenCalledTimes(2);
    fake.resolve('backTranslate', 'Hey');
    await tick();
    expect(state().result?.main.back).toEqual({ status: 'done', value: 'Hey' });
  });

  it('shows the offline message without calling', async () => {
    const { fake, controller, state, setOnline } = setup();
    setOnline(false);
    controller.setEnglish('Hi');
    await controller.submit();
    expect(fake.service.writeReply).not.toHaveBeenCalled();
    expect(state().error).toEqual({ kind: 'offline', message: GEMINI_ERROR_TEXT.offline });
  });

  it('cancel shows no error', async () => {
    const { fake, controller, state } = setup();
    controller.setEnglish('Hi');
    const done = controller.submit();
    controller.cancel();
    await done;
    expect(fake.service.writeReply.mock.calls[0]![1].signal?.aborted).toBe(true);
    expect(state().busy).toBe(false);
    expect(state().error).toBeNull();
    expect(state().result).toBeNull();
  });

  it('copy sets copied for two seconds', async () => {
    vi.useFakeTimers();
    const copy = vi.fn(async () => true);
    const { fake, controller, state } = setup({ copy });
    fake.auto.backTranslate = () => 'Hi';
    controller.setEnglish('Hi');
    const done = controller.submit();
    fake.resolve('writeReply', 'やあ');
    await done;
    await controller.copy();
    expect(copy).toHaveBeenCalledWith('やあ');
    expect(state().copied).toBe(true);
    vi.advanceTimersByTime(COPIED_MS - 1);
    expect(state().copied).toBe(true);
    vi.advanceTimersByTime(1);
    expect(state().copied).toBe(false);
  });

  it('a failed copy says so', async () => {
    const { fake, controller, state } = setup({ copy: async () => false });
    controller.setEnglish('Hi');
    const done = controller.submit();
    fake.resolve('writeReply', 'やあ');
    await done;
    await controller.copy();
    expect(state().copied).toBe(false);
    expect(state().copyFailed).toBe(true);
  });

  it('follows the settings defaults until the user picks a register here', () => {
    const { controller, state } = setup();
    controller.syncDefaults('casual', true);
    expect(state().register).toBe('casual');
    expect(state().showReading).toBe(true);
    controller.setRegister('formal');
    controller.syncDefaults('polite', true);
    expect(state().register).toBe('formal');
  });

  it('records replies made in a thread into the Read session', async () => {
    const { fake, controller, store, history } = setup();
    fake.auto.backTranslate = () => 'See you';
    const sessionId = history.recordRead('text', SAMPLE_READ, 'ja');
    controller.setContext({ messages: SAMPLE_READ.messages, sessionId });
    controller.setEnglish('See you');
    const done = controller.submit();
    fake.resolve('writeReply', 'またね');
    await done;
    await tick();
    await history.flush();
    const session = store.sessions.get(sessionId)!;
    expect(session.entries.map((e) => e.type)).toEqual(['read', 'reply']);
    expect(session.entries[1]).toEqual({
      type: 'reply',
      english: 'See you',
      reply: 'またね',
      register: 'polite',
      backTranslation: 'See you',
    });
  });
});
