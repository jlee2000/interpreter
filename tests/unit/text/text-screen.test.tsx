// @vitest-environment happy-dom
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GlossItem, ImageInput } from '../../../src/contracts';
import { GeminiError } from '../../../src/contracts';
import { GEMINI_ERROR_TEXT } from '../../../src/core/messages';
import { TID } from '../../../src/core/testids';
import { prepareImage, type PreparedImage } from '../../../src/features/text/images';
import { HOME_LANGUAGE } from '../../../src/config/languages';
import { createFakeServices, JA, SAMPLE_READ } from './fakes';
import { renderText, settle } from './render';

// happy-dom has no canvas: image preparation is replaced by a fake that encodes the file name.
vi.mock('../../../src/features/text/images', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/features/text/images')>();
  return { ...actual, prepareImage: vi.fn() };
});

const fakePrepared = async (file: Blob): Promise<PreparedImage> => {
  const name = await file.text();
  if (name.startsWith('broken')) throw new Error('undecodable');
  return {
    input: { mimeType: 'image/png', data: btoa(name) },
    width: 100,
    height: 200,
    thumbnail: 'data:image/jpeg;base64,AAAA',
    bytes: name.length,
  };
};

const png = (name: string) => new File([name], `${name}.png`, { type: 'image/png' });

beforeEach(() => {
  vi.mocked(prepareImage).mockReset();
  vi.mocked(prepareImage).mockImplementation(fakePrepared);
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'onLine');
});

function setup(options: Parameters<typeof createFakeServices>[0] = {}) {
  const fakes = createFakeServices(options);
  const user = userEvent.setup();
  const view = renderText(fakes.services);
  return { ...fakes, user, view };
}

const byId = (id: string) => screen.getByTestId(id);
const allById = (id: string) => screen.queryAllByTestId(id);

async function readSample(ctx: ReturnType<typeof setup>, text = '金曜日の夜ご飯、まだ大丈夫？') {
  await ctx.user.type(byId(TID.readInput), text);
  await ctx.user.click(byId(TID.readSubmit));
  await settle(() => ctx.gemini.resolve('readText', SAMPLE_READ));
}

describe('Text screen: shell', () => {
  it('renders the screen with Read selected and both panels mounted', () => {
    setup();
    expect(byId(TID.screenText).tagName).toBe('SECTION');
    expect(byId(TID.textTabRead).getAttribute('aria-pressed')).toBe('true');
    expect(byId(TID.textTabReply).getAttribute('aria-pressed')).toBe('false');
    expect(byId(TID.readInput)).toBeTruthy();
    expect(byId(TID.replyInput)).toBeTruthy();
  });

  it('keeps what was typed when switching between Read and Reply', async () => {
    const ctx = setup();
    await ctx.user.type(byId(TID.readInput), 'こんにちは');
    await ctx.user.click(byId(TID.textTabReply));
    await ctx.user.type(byId(TID.replyInput), 'Hello');
    await ctx.user.click(byId(TID.textTabRead));
    expect((byId(TID.readInput) as HTMLTextAreaElement).value).toBe('こんにちは');
    expect((byId(TID.replyInput) as HTMLTextAreaElement).value).toBe('Hello');
  });

  it('shows the no-key notice and disables submit buttons without a key', () => {
    setup({ key: null });
    expect(byId(TID.noKeyNotice)).toBeTruthy();
    expect((byId(TID.readSubmit) as HTMLButtonElement).disabled).toBe(true);
    expect((byId(TID.replySubmit) as HTMLButtonElement).disabled).toBe(true);
  });

  it('does not ask for a key in demo mode', () => {
    setup({ key: null, demo: true });
    expect(allById(TID.noKeyNotice)).toHaveLength(0);
  });
});

describe('Text screen: Read', () => {
  it('reads pasted text and shows the gist and every message in order', async () => {
    const ctx = setup();
    await ctx.user.type(byId(TID.readInput), '金曜日の夜ご飯、まだ大丈夫？');
    expect((byId(TID.readSubmit) as HTMLButtonElement).textContent).toBe('Translate');
    await ctx.user.click(byId(TID.readSubmit));
    expect(byId(TID.readBusy).textContent).toContain('Reading…');
    expect(ctx.gemini.service.readText).toHaveBeenCalledWith('金曜日の夜ご飯、まだ大丈夫？', {
      partner: JA,
      signal: expect.any(AbortSignal),
    });
    await settle(() => ctx.gemini.resolve('readText', SAMPLE_READ));

    expect(allById(TID.readBusy)).toHaveLength(0);
    expect(byId(TID.readGist).textContent).toBe(SAMPLE_READ.gist);
    const messages = allById(TID.readMessage);
    expect(messages.map((m) => m.getAttribute('data-speaker'))).toEqual(['them', 'me', 'unknown']);
    messages.forEach((message, index) => {
      const expected = SAMPLE_READ.messages[index]!;
      const original = within(message).getByTestId(TID.readMessageOriginal);
      expect(original.textContent).toBe(expected.original);
      expect(original.getAttribute('lang')).toBe('ja');
      expect(within(message).getByTestId(TID.readMessageEnglish).textContent).toBe(expected.english);
      expect(within(message).queryAllByTestId(TID.readMessageNote)).toHaveLength(expected.note ? 1 : 0);
    });
    expect(within(messages[2]!).getByTestId(TID.readMessageNote).textContent).toContain(SAMPLE_READ.messages[2]!.note!);
  });

  it('reads screenshots with the prepared images in order', async () => {
    const ctx = setup();
    await ctx.user.upload(byId(TID.readFile) as HTMLInputElement, [png('first'), png('second')]);
    await waitFor(() => expect(allById(TID.readImage)).toHaveLength(2));
    expect(within(byId(TID.readImages)).getAllByRole('img')).toHaveLength(2);
    await ctx.user.click(byId(TID.readSubmit));
    await waitFor(() => expect(ctx.gemini.service.readScreenshots).toHaveBeenCalledTimes(1));
    const [images, options] = ctx.gemini.service.readScreenshots.mock.calls[0]!;
    expect(images).toEqual<ImageInput[]>([
      { mimeType: 'image/png', data: btoa('first') },
      { mimeType: 'image/png', data: btoa('second') },
    ]);
    expect(options).toEqual({ partner: JA, signal: expect.any(AbortSignal) });
    await settle(() => ctx.gemini.resolve('readScreenshots', SAMPLE_READ));
    expect(allById(TID.readMessage)).toHaveLength(3);
  });

  it('lets images win over text, with a note that the text is ignored', async () => {
    const ctx = setup();
    await ctx.user.type(byId(TID.readInput), 'some text');
    await ctx.user.upload(byId(TID.readFile) as HTMLInputElement, png('shot'));
    await waitFor(() => expect(allById(TID.readImage)).toHaveLength(1));
    expect(screen.getByText(/text above is ignored/)).toBeTruthy();
    await ctx.user.click(byId(TID.readSubmit));
    await waitFor(() => expect(ctx.gemini.service.readScreenshots).toHaveBeenCalledTimes(1));
    expect(ctx.gemini.service.readText).not.toHaveBeenCalled();
  });

  it('removes a thumbnail', async () => {
    const ctx = setup();
    await ctx.user.upload(byId(TID.readFile) as HTMLInputElement, [png('a'), png('b')]);
    await waitFor(() => expect(allById(TID.readImage)).toHaveLength(2));
    await ctx.user.click(allById(TID.readImageRemove)[0]!);
    expect(allById(TID.readImage)).toHaveLength(1);
    expect(within(byId(TID.readImages)).getByRole('img').getAttribute('alt')).toBe('Screenshot 1');
  });

  it('skips an image that cannot be decoded, with a plain message', async () => {
    const ctx = setup();
    await ctx.user.upload(byId(TID.readFile) as HTMLInputElement, [png('broken'), png('fine')]);
    await waitFor(() => expect(screen.getByText('This image could not be read.')).toBeTruthy());
    expect(allById(TID.readImage)).toHaveLength(1);
  });

  it('adds images pasted onto the panel', async () => {
    setup();
    const file = png('pasted');
    fireEvent.paste(byId(TID.readInput), { clipboardData: { files: [file], items: [], types: ['Files'] } });
    await waitFor(() => expect(allById(TID.readImage)).toHaveLength(1));
  });

  it('highlights the drop target on drag-over and adds dropped images', async () => {
    setup();
    const zone = byId(TID.readDropzone);
    fireEvent.dragEnter(zone, { dataTransfer: { types: ['Files'], files: [] } });
    fireEvent.dragOver(zone, { dataTransfer: { types: ['Files'], files: [], dropEffect: 'none' } });
    expect(zone.getAttribute('data-dragover')).toBe('true');
    fireEvent.drop(zone, { dataTransfer: { types: ['Files'], files: [png('dropped')] } });
    expect(zone.getAttribute('data-dragover')).toBeNull();
    await waitFor(() => expect(allById(TID.readImage)).toHaveLength(1));
  });

  it('shows a hint when the clipboard cannot be read', async () => {
    const ctx = setup();
    const refusal = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { read: vi.fn(async () => Promise.reject(refusal)), readText: vi.fn() },
    });
    await ctx.user.click(byId(TID.readPaste));
    await waitFor(() => expect(screen.getByText(/choose Paste/)).toBeTruthy());
  });

  it('cancel stops the request without showing an error', async () => {
    const ctx = setup();
    await ctx.user.type(byId(TID.readInput), 'x');
    await ctx.user.click(byId(TID.readSubmit));
    await ctx.user.click(within(byId(TID.readBusy)).getByRole('button', { name: 'Cancel' }));
    await settle();
    expect(allById(TID.readBusy)).toHaveLength(0);
    expect(allById(TID.textError)).toHaveLength(0);
    expect(ctx.gemini.service.readText.mock.calls[0]![1].signal?.aborted).toBe(true);
    expect((byId(TID.readSubmit) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows the offline message without calling when the device is offline', async () => {
    const ctx = setup();
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    await ctx.user.type(byId(TID.readInput), 'x');
    await ctx.user.click(byId(TID.readSubmit));
    const banner = byId(TID.textError);
    expect(banner.getAttribute('data-kind')).toBe('offline');
    expect(banner.textContent).toBe(GEMINI_ERROR_TEXT.offline);
    expect(ctx.gemini.service.readText).not.toHaveBeenCalled();
  });

  it('shows an error with the right text and data-kind', async () => {
    const ctx = setup();
    await ctx.user.type(byId(TID.readInput), 'x');
    await ctx.user.click(byId(TID.readSubmit));
    await settle(() => ctx.gemini.reject('readText', new GeminiError('quota', 'quota', { status: 429 })));
    const banner = byId(TID.textError);
    expect(banner.className).toBe('banner banner-error');
    expect(banner.getAttribute('data-kind')).toBe('quota');
    expect(banner.textContent).toBe(GEMINI_ERROR_TEXT.quota);
  });

  it('Clear resets the input and the result', async () => {
    const ctx = setup();
    await readSample(ctx);
    await ctx.user.click(byId(TID.readClear));
    expect((byId(TID.readInput) as HTMLTextAreaElement).value).toBe('');
    expect(allById(TID.readResult)).toHaveLength(0);
  });

  it('Explain opens a sheet, lists the gloss, caches it, and closes from the backdrop', async () => {
    const ctx = setup();
    await readSample(ctx);
    const gloss: GlossItem[] = [
      { surface: '金曜日', reading: 'kin’yōbi', meaning: 'Friday' },
      { surface: 'まだ', meaning: 'still', note: 'Here: "is it still on?"' },
    ];
    await ctx.user.click(allById(TID.readMessage)[0]!);
    const sheet = byId(TID.explainSheet);
    expect(sheet.className).toContain('sheet');
    expect(sheet.parentElement?.className).toContain('overlay');
    expect(within(sheet).getByText('Explaining…')).toBeTruthy();
    expect(ctx.gemini.service.explain).toHaveBeenCalledWith(SAMPLE_READ.messages[0]!.original, { partner: JA });
    await settle(() => ctx.gemini.resolve('explain', gloss));
    const items = allById(TID.explainItem);
    expect(items).toHaveLength(2);
    expect(items[0]!.textContent).toContain('kin’yōbi');
    expect(items[1]!.textContent).toContain('Here: "is it still on?"');

    await ctx.user.click(byId(TID.explainClose));
    expect(allById(TID.explainSheet)).toHaveLength(0);
    await ctx.user.click(allById(TID.readMessage)[0]!);
    expect(allById(TID.explainItem)).toHaveLength(2);
    expect(ctx.gemini.service.explain).toHaveBeenCalledTimes(1);

    await ctx.user.click(byId(TID.explainSheet).parentElement!);
    expect(allById(TID.explainSheet)).toHaveLength(0);
  });

  it('Explain shows the error message on failure', async () => {
    const ctx = setup();
    await readSample(ctx);
    await ctx.user.click(allById(TID.readMessage)[1]!);
    await settle(() => ctx.gemini.reject('explain', new GeminiError('blocked', 'blocked')));
    const banner = within(byId(TID.explainSheet)).getByTestId(TID.textError);
    expect(banner.getAttribute('data-kind')).toBe('blocked');
    expect(banner.textContent).toBe(GEMINI_ERROR_TEXT.blocked);
  });

  it('"Reply to this" switches to Reply and carries the thread', async () => {
    const ctx = setup();
    await readSample(ctx);
    await ctx.user.click(byId(TID.readReplyToThis));
    expect(byId(TID.textTabReply).getAttribute('aria-pressed')).toBe('true');
    expect(byId(TID.replyContext).textContent).toContain('Using the thread from Read (3 messages)');
    await ctx.user.type(byId(TID.replyInput), 'Yes, 8 works');
    await ctx.user.click(byId(TID.replySubmit));
    expect(ctx.gemini.service.writeReply).toHaveBeenCalledWith('Yes, 8 works', {
      partner: JA,
      register: 'polite',
      thread: SAMPLE_READ.messages,
      signal: expect.any(AbortSignal),
    });
  });

  it('the thread can be removed from the reply', async () => {
    const ctx = setup();
    await readSample(ctx);
    await ctx.user.click(byId(TID.readReplyToThis));
    await ctx.user.click(byId(TID.replyContextClear));
    expect(allById(TID.replyContext)).toHaveLength(0);
    await ctx.user.type(byId(TID.replyInput), 'Hi');
    await ctx.user.click(byId(TID.replySubmit));
    expect(ctx.gemini.service.writeReply.mock.calls[0]![1]).not.toHaveProperty('thread');
  });
});

describe('Text screen: Reply', () => {
  async function writeReply(ctx: ReturnType<typeof setup>, english: string, reply: string) {
    await ctx.user.click(byId(TID.textTabReply));
    await ctx.user.clear(byId(TID.replyInput));
    await ctx.user.type(byId(TID.replyInput), english);
    await ctx.user.click(byId(TID.replySubmit));
    await settle(() => ctx.gemini.resolve('writeReply', reply));
  }

  it('shows the reply before the back-translation resolves, then the back-translation', async () => {
    const ctx = setup();
    await ctx.user.click(byId(TID.textTabReply));
    expect((byId(TID.replyInput) as HTMLTextAreaElement).placeholder).toBe('Type your reply in English');
    await ctx.user.type(byId(TID.replyInput), 'See you at 8');
    expect(byId(TID.replySubmit).textContent).toBe('Write reply');
    await ctx.user.click(byId(TID.replySubmit));
    expect(byId(TID.replyBusy)).toBeTruthy();
    await settle(() => ctx.gemini.resolve('writeReply', '8時にね'));

    const text = byId(TID.replyText);
    expect(text.textContent).toBe('8時にね');
    expect(text.getAttribute('lang')).toBe('ja');
    expect(byId(TID.replyBackBusy)).toBeTruthy();
    expect(allById(TID.replyBackTranslation)).toHaveLength(0);
    expect(screen.getByText('What this says, translated back independently')).toBeTruthy();
    expect(ctx.gemini.service.backTranslate.mock.calls).toEqual([['8時にね', { partner: JA }]]);

    await settle(() => ctx.gemini.resolve('backTranslate', 'At 8, then.'));
    expect(byId(TID.replyBackTranslation).textContent).toBe('At 8, then.');
    expect(allById(TID.replyBackBusy)).toHaveLength(0);
  });

  it('a failed back-translation shows a small error with Retry', async () => {
    const ctx = setup();
    await writeReply(ctx, 'Hi', 'やあ');
    await settle(() => ctx.gemini.reject('backTranslate', new GeminiError('network', 'down')));
    expect(screen.getByText(GEMINI_ERROR_TEXT.network)).toBeTruthy();
    await ctx.user.click(screen.getByRole('button', { name: 'Retry' }));
    await settle(() => ctx.gemini.resolve('backTranslate', 'Hey'));
    expect(byId(TID.replyBackTranslation).textContent).toBe('Hey');
  });

  it('starts from the settings register and sends the selected one', async () => {
    const ctx = setup({ settings: { register: 'casual' } });
    await ctx.user.click(byId(TID.textTabReply));
    expect(byId(TID.replyRegisterCasual).getAttribute('aria-pressed')).toBe('true');
    await ctx.user.click(byId(TID.replyRegisterFormal));
    expect(byId(TID.replyRegisterFormal).getAttribute('aria-pressed')).toBe('true');
    expect(ctx.settings.get().register).toBe('casual');
    await ctx.user.type(byId(TID.replyInput), 'Thank you');
    await ctx.user.click(byId(TID.replySubmit));
    expect(ctx.gemini.service.writeReply.mock.calls[0]![1].register).toBe('formal');
  });

  it('changing the register and writing again gives a new reply', async () => {
    const ctx = setup();
    ctx.gemini.auto.backTranslate = () => 'Thanks';
    await writeReply(ctx, 'Thanks', 'ありがとう');
    await ctx.user.click(byId(TID.replyRegisterFormal));
    await ctx.user.click(byId(TID.replySubmit));
    expect(ctx.gemini.service.writeReply.mock.calls[1]![1].register).toBe('formal');
    await settle(() => ctx.gemini.resolve('writeReply', 'ありがとうございます'));
    expect(byId(TID.replyText).textContent).toBe('ありがとうございます');
  });

  it('lists alternatives with their own back-translations and promotes one', async () => {
    const ctx = setup();
    await writeReply(ctx, 'Okay', '了解');
    await settle(() => ctx.gemini.resolve('backTranslate', 'Roger'));
    await ctx.user.click(byId(TID.replyAlternatives));
    expect(ctx.gemini.service.replyAlternatives).toHaveBeenCalledWith('Okay', '了解', {
      partner: JA,
      register: 'polite',
      signal: expect.any(AbortSignal),
    });
    await settle(() => ctx.gemini.resolve('replyAlternatives', ['わかった', 'オッケー']));
    const alternatives = allById(TID.replyAlternative);
    expect(alternatives).toHaveLength(2);
    expect(ctx.gemini.service.backTranslate).toHaveBeenCalledWith('わかった', { partner: JA });
    expect(ctx.gemini.service.backTranslate).toHaveBeenCalledWith('オッケー', { partner: JA });
    await settle(() => {
      ctx.gemini.resolve('backTranslate', 'Got it');
      ctx.gemini.resolve('backTranslate', 'OK');
    });
    expect(alternatives[0]!.textContent).toContain('Got it');
    expect(alternatives[1]!.textContent).toContain('OK');

    await ctx.user.click(allById(TID.replyAlternative)[1]!);
    expect(byId(TID.replyText).textContent).toBe('オッケー');
    expect(byId(TID.replyBackTranslation).textContent).toBe('OK');
    expect(allById(TID.replyAlternative).map((a) => a.textContent)).toEqual([
      expect.stringContaining('わかった'),
      expect.stringContaining('了解'),
    ]);
  });

  it('copy writes the reply to the clipboard and sets data-copied', async () => {
    const ctx = setup();
    await writeReply(ctx, 'Thanks', 'ありがとう');
    const copy = byId(TID.replyCopy);
    expect(copy.getAttribute('data-copied')).toBeNull();
    await ctx.user.click(copy);
    await waitFor(() => expect(byId(TID.replyCopy).getAttribute('data-copied')).toBe('true'));
    expect(byId(TID.replyCopy).textContent).toBe('Copied');
    expect(await navigator.clipboard.readText()).toBe('ありがとう');
  });

  it('the reading toggle is labelled with the reading name and fetches on demand', async () => {
    const ctx = setup({ settings: { showReadings: false } });
    await writeReply(ctx, 'Thanks', 'ありがとう');
    const toggle = byId(TID.replyReadingToggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('switch', { name: 'Romaji' })).toBe(toggle);
    expect(ctx.gemini.service.reading).not.toHaveBeenCalled();
    await ctx.user.click(toggle);
    expect(ctx.gemini.service.reading).toHaveBeenCalledWith('ありがとう', { partner: JA });
    await settle(() => ctx.gemini.resolve('reading', 'arigatō'));
    expect(byId(TID.replyReading).textContent).toBe('arigatō');
  });

  it('hides the reading toggle for a partner without a reading system', async () => {
    const ctx = setup();
    const noReading = { ...JA, code: 'xx', reading: null };
    ctx.services.partner = () => noReading;
    await writeReply(ctx, 'Hi', 'hi');
    expect(allById(TID.replyReadingToggle)).toHaveLength(0);
  });

  it('ignores a stale reply that arrives after a newer one', async () => {
    const ctx = setup();
    ctx.gemini.control.ignoreAbort = true;
    await ctx.user.click(byId(TID.textTabReply));
    await ctx.user.type(byId(TID.replyInput), 'first');
    await ctx.user.click(byId(TID.replySubmit));
    await ctx.user.click(within(byId(TID.replyBusy)).getByRole('button', { name: 'Cancel' }));
    await ctx.user.clear(byId(TID.replyInput));
    await ctx.user.type(byId(TID.replyInput), 'second');
    await ctx.user.click(byId(TID.replySubmit));
    await settle(() => ctx.gemini.resolve('writeReply', '二番目', 1));
    expect(byId(TID.replyText).textContent).toBe('二番目');
    await settle(() => ctx.gemini.resolve('writeReply', '一番目', 0));
    expect(byId(TID.replyText).textContent).toBe('二番目');
  });
});

describe('Text screen: languages come from configuration', () => {
  it('marks home-language text with the home code and names it from config', async () => {
    const fakes = createFakeServices();
    fakes.services.home = { ...HOME_LANGUAGE, code: 'en-GB', name: 'British English' };
    const user = userEvent.setup();
    renderText(fakes.services);
    expect((byId(TID.readInput) as HTMLTextAreaElement).placeholder).toContain('or British English');
    await user.type(byId(TID.readInput), 'x');
    await user.click(byId(TID.readSubmit));
    await settle(() => fakes.gemini.resolve('readText', SAMPLE_READ));
    expect(byId(TID.readGist).getAttribute('lang')).toBe('en-GB');
    for (const english of allById(TID.readMessageEnglish)) expect(english.getAttribute('lang')).toBe('en-GB');
    expect(byId(TID.readMessageNote).getAttribute('lang')).toBe('en-GB');

    await user.click(byId(TID.textTabReply));
    const input = byId(TID.replyInput) as HTMLTextAreaElement;
    expect(input.getAttribute('lang')).toBe('en-GB');
    expect(input.placeholder).toBe('Type your reply in British English');
    expect(screen.getByText('Your reply in British English')).toBeTruthy();
    await user.type(input, 'Hi');
    await user.click(byId(TID.replySubmit));
    await settle(() => fakes.gemini.resolve('writeReply', 'やあ'));
    await settle(() => fakes.gemini.resolve('backTranslate', 'Hey'));
    expect(byId(TID.replyBackTranslation).getAttribute('lang')).toBe('en-GB');
    expect(byId(TID.replyText).getAttribute('lang')).toBe('ja');
  });
});

describe('Text screen: history', () => {
  it('a back-translation that arrives after the session was deleted saves nothing', async () => {
    const ctx = setup();
    await ctx.user.click(byId(TID.textTabReply));
    await ctx.user.type(byId(TID.replyInput), 'Good morning');
    await ctx.user.click(byId(TID.replySubmit));
    await settle(() => ctx.gemini.resolve('writeReply', 'おはよう'));
    await waitFor(() => expect(ctx.history.sessions.size).toBe(1));
    await ctx.history.clear(); // History "Delete all"
    await settle(() => ctx.gemini.resolve('backTranslate', 'Good morning'));
    await settle();
    expect(byId(TID.replyBackTranslation).textContent).toBe('Good morning');
    expect(ctx.history.sessions.size).toBe(0);
    expect(ctx.history.put).toHaveBeenCalledTimes(1);
  });

  it('saves a Read session, appends the thread reply, and updates it with the back-translation', async () => {
    const ctx = setup();
    await readSample(ctx);
    await ctx.user.click(byId(TID.readReplyToThis));
    await ctx.user.type(byId(TID.replyInput), 'Yes, 8 works');
    await ctx.user.click(byId(TID.replySubmit));
    await settle(() => ctx.gemini.resolve('writeReply', 'うん、8時で大丈夫'));
    await settle(() => ctx.gemini.resolve('backTranslate', 'Yeah, 8 is fine.'));

    await waitFor(() => expect(ctx.history.put).toHaveBeenCalledTimes(3));
    const sessions = [...ctx.history.sessions.values()];
    expect(sessions).toHaveLength(1);
    const session = sessions[0]!;
    expect(session.kind).toBe('text');
    expect(session.partnerLanguage).toBe('ja');
    expect(session.title.startsWith('A friend asks whether dinner')).toBe(true);
    expect(session.entries).toEqual([
      { type: 'read', input: 'text', result: SAMPLE_READ },
      {
        type: 'reply',
        english: 'Yes, 8 works',
        reply: 'うん、8時で大丈夫',
        register: 'polite',
        backTranslation: 'Yeah, 8 is fine.',
      },
    ]);
  });

  it('puts a reply without a thread in its own session', async () => {
    const ctx = setup();
    await ctx.user.click(byId(TID.textTabReply));
    await ctx.user.type(byId(TID.replyInput), 'Good morning');
    await ctx.user.click(byId(TID.replySubmit));
    await settle(() => ctx.gemini.resolve('writeReply', 'おはよう'));
    await waitFor(() => expect(ctx.history.put).toHaveBeenCalled());
    const sessions = [...ctx.history.sessions.values()];
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.title).toBe('Good morning');
    expect(sessions[0]!.entries).toEqual([
      { type: 'reply', english: 'Good morning', reply: 'おはよう', register: 'polite' },
    ]);
  });

  it('a history failure never blocks the screen', async () => {
    const ctx = setup();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    ctx.history.put.mockRejectedValue(new Error('IndexedDB unavailable'));
    await readSample(ctx);
    expect(allById(TID.readMessage)).toHaveLength(3);
    await waitFor(() => expect(warn).toHaveBeenCalled());
    expect(allById(TID.textError)).toHaveLength(0);
  });
});
