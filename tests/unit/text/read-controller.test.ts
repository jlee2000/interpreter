import { describe, expect, it, vi } from 'vitest';
import type { GlossItem, ImageInput } from '../../../src/contracts';
import { GeminiError } from '../../../src/contracts';
import { GEMINI_ERROR_TEXT } from '../../../src/core/messages';
import { PASTE_HINT, type ClipboardContent } from '../../../src/features/text/clipboard';
import { createTextHistory } from '../../../src/features/text/history';
import { ImageReadError, MAX_IMAGES, type PreparedImage } from '../../../src/features/text/images';
import { createReadController, type ReadDeps } from '../../../src/features/text/read-controller';
import { createFakeGemini, createMemoryHistory, deferred, JA, SAMPLE_READ } from './fakes';

const tick = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

const prepared = (tag: string): PreparedImage => ({
  input: { mimeType: 'image/png', data: btoa(tag) },
  width: 100,
  height: 200,
  thumbnail: '',
  bytes: tag.length,
});

const file = (name: string, type = 'image/png') => new File([name], name, { type });

function setup(overrides: Partial<ReadDeps> = {}) {
  const fake = createFakeGemini();
  const store = createMemoryHistory();
  const history = createTextHistory({ store });
  const prepare = vi.fn(async (blob: Blob) => prepared(await blob.text()));
  const controller = createReadController({
    gemini: () => fake.service,
    partner: () => JA,
    online: () => true,
    history,
    prepare,
    ...overrides,
  });
  return { fake, store, history, controller, prepare, state: () => controller.store.get() };
}

describe('read controller', () => {
  it('reads text and records a history session', async () => {
    const { fake, controller, state, store, history } = setup();
    controller.setText('  金曜日の夜ご飯、まだ大丈夫？  ');
    const done = controller.submit();
    expect(fake.service.readText).toHaveBeenCalledWith('金曜日の夜ご飯、まだ大丈夫？', {
      partner: JA,
      signal: expect.any(AbortSignal),
    });
    fake.resolve('readText', SAMPLE_READ);
    await done;
    expect(state().result?.data).toEqual(SAMPLE_READ);
    expect(state().result?.input).toBe('text');
    await history.flush();
    expect([...store.sessions.values()].map((s) => s.entries)).toEqual([
      [{ type: 'read', input: 'text', result: SAMPLE_READ }],
    ]);
  });

  it('adds images in the order given and sends them in that order; images win over text', async () => {
    const { fake, controller, state } = setup();
    controller.setText('ignored text');
    await controller.addFiles([file('one'), file('two'), file('three')]);
    expect(state().images.map((i) => atob(i.input.data))).toEqual(['one', 'two', 'three']);
    const done = controller.submit();
    await tick();
    expect(fake.service.readText).not.toHaveBeenCalled();
    const sent = fake.service.readScreenshots.mock.calls[0]![0] as ImageInput[];
    expect(sent.map((i) => atob(i.data))).toEqual(['one', 'two', 'three']);
    fake.resolve('readScreenshots', SAMPLE_READ);
    await done;
    expect(state().result?.input).toBe('screenshots');
  });

  it('keeps order across overlapping adds even when preparation times differ', async () => {
    const gates = [deferred<void>(), deferred<void>()];
    let call = 0;
    const prepare = vi.fn(async (blob: Blob) => {
      const gate = gates[call++];
      if (gate) await gate.promise;
      return prepared(await blob.text());
    });
    const { controller, state } = setup({ prepare });
    const a = controller.addFiles([file('first')]);
    const b = controller.addFiles([file('second')]);
    expect(state().preparing).toBe(2);
    gates[1]!.resolve();
    gates[0]!.resolve();
    await Promise.all([a, b]);
    expect(state().images.map((i) => atob(i.input.data))).toEqual(['first', 'second']);
    expect(state().preparing).toBe(0);
  });

  it('skips an unreadable image with a plain message and keeps the rest', async () => {
    const prepare = vi.fn(async (blob: Blob) => {
      const name = await blob.text();
      if (name === 'bad') throw new ImageReadError();
      return prepared(name);
    });
    const { controller, state } = setup({ prepare });
    await controller.addFiles([file('good'), file('bad')]);
    expect(state().images).toHaveLength(1);
    expect(state().notice).toBe('This image could not be read.');
  });

  it(`stops at ${MAX_IMAGES} images`, async () => {
    const { controller, state } = setup();
    await controller.addFiles(Array.from({ length: MAX_IMAGES + 2 }, (_, i) => file(`img${i}`)));
    expect(state().images).toHaveLength(MAX_IMAGES);
    expect(state().notice).toContain('Up to 6');
  });

  it('rejects non-image files', async () => {
    const { controller, state, prepare } = setup();
    await controller.addFiles([file('notes.txt', 'text/plain')]);
    expect(prepare).not.toHaveBeenCalled();
    expect(state().notice).toBe('Only images can be added.');
  });

  it('clear drops images still being prepared', async () => {
    const gate = deferred<void>();
    const prepare = vi.fn(async (blob: Blob) => {
      await gate.promise;
      return prepared(await blob.text());
    });
    const { controller, state } = setup({ prepare });
    const adding = controller.addFiles([file('late')]);
    controller.clear();
    gate.resolve();
    await adding;
    expect(state().images).toEqual([]);
    expect(state().preparing).toBe(0);
  });

  it('ignores a late response for an older request', async () => {
    const { fake, controller, state } = setup();
    fake.control.ignoreAbort = true;
    controller.setText('first');
    const first = controller.submit();
    controller.cancel();
    controller.setText('second');
    const second = controller.submit();
    const newer = { gist: 'newer', messages: [] };
    fake.resolve('readText', newer, 1);
    await second;
    fake.resolve('readText', { gist: 'older', messages: [] }, 0);
    await first;
    expect(state().result?.data).toEqual(newer);
  });

  it('shows errors through describeError, and an abort as nothing', async () => {
    const { fake, controller, state } = setup();
    controller.setText('x');
    const failing = controller.submit();
    fake.reject('readText', new GeminiError('rate-limit', 'slow down', { status: 429 }));
    await failing;
    expect(state().error).toEqual({ kind: 'rate-limit', message: GEMINI_ERROR_TEXT['rate-limit'] });
    const aborted = controller.submit();
    fake.reject('readText', new GeminiError('aborted', 'aborted'));
    await aborted;
    expect(state().error).toBeNull();
  });

  it('shows no-key when there is no key', async () => {
    const { controller, state } = setup({
      gemini: () => {
        throw new GeminiError('no-key', 'none');
      },
    });
    controller.setText('x');
    await controller.submit();
    expect(state().error?.kind).toBe('no-key');
  });

  it('caches glosses per message for the life of the result, but not failures', async () => {
    const { fake, controller, state } = setup();
    controller.setText('x');
    const done = controller.submit();
    fake.resolve('readText', SAMPLE_READ);
    await done;
    const gloss: GlossItem[] = [{ surface: '金曜日', reading: 'kin’yōbi', meaning: 'Friday' }];

    controller.openExplain(0);
    expect(state().explain).toEqual({ index: 0, status: 'loading', items: [], error: null });
    expect(fake.service.explain).toHaveBeenCalledWith(SAMPLE_READ.messages[0]!.original, { partner: JA });
    fake.resolve('explain', gloss);
    await tick();
    expect(state().explain?.items).toEqual(gloss);
    controller.closeExplain();
    controller.openExplain(0);
    expect(state().explain).toEqual({ index: 0, status: 'done', items: gloss, error: null });
    expect(fake.service.explain).toHaveBeenCalledTimes(1);

    controller.openExplain(1);
    fake.reject('explain', new GeminiError('network', 'down'));
    await tick();
    expect(state().explain?.status).toBe('error');
    controller.openExplain(1);
    expect(fake.service.explain).toHaveBeenCalledTimes(3);
  });

  it('paste puts clipboard text in, adds clipboard images, and hints on refusal', async () => {
    let content: ClipboardContent = { kind: 'text', text: 'こんにちは' };
    const { controller, state } = setup({ readClipboard: async () => content });
    await controller.paste();
    expect(state().text).toBe('こんにちは');
    content = { kind: 'images', files: [file('clip')] };
    await controller.paste();
    expect(state().images.map((i) => atob(i.input.data))).toEqual(['clip']);
    content = { kind: 'refused' };
    await controller.paste();
    expect(state().notice).toBe(PASTE_HINT);
  });
});
