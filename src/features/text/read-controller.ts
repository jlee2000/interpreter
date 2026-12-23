import type { GeminiService, GlossItem, ImageInput, LanguageConfig, ReadResult, ThreadMessage } from '../../contracts';
import { GeminiError } from '../../contracts';
import { describeError } from '../../core/messages';
import { readClipboard, PASTE_HINT, type ClipboardContent } from './clipboard';
import type { TextHistory } from './history';
import { newId } from './ids';
import {
  fitBudget,
  ImagesTooLargeError,
  IMAGE_READ_MESSAGE,
  MAX_IMAGES,
  prepareImage,
  type PreparedImage,
} from './images';
import { createLatestOnly } from './latest';
import { createStore, type Store } from './store';

/** What an error banner shows: the kind for `data-kind` and the plain-words message. */
export type ShownError = ReturnType<typeof describeError>;

export interface ReadImage {
  id: string;
  input: ImageInput;
  /** The original file, kept so an over-budget request can re-encode it. */
  source: Blob;
  thumbnail: string;
  width: number;
  height: number;
}

export interface ReadResultView {
  id: string;
  data: ReadResult;
  /** The partner language the request was made with. */
  partner: LanguageConfig;
  input: 'text' | 'screenshots';
  /** Thread id from `TextHistory.recordRead`, so replies in this thread land in its session. */
  sessionId: string;
}

export interface ExplainView {
  index: number;
  status: 'loading' | 'done' | 'error';
  items: GlossItem[];
  error: ShownError | null;
}

export interface ReadState {
  text: string;
  images: ReadImage[];
  /** Images still being decoded and encoded. */
  preparing: number;
  /** A plain notice that is not a Gemini error (an unreadable image, the paste hint). */
  notice: string | null;
  busy: boolean;
  error: ShownError | null;
  result: ReadResultView | null;
  explain: ExplainView | null;
}

export interface ReadDeps {
  gemini(): GeminiService;
  partner(): LanguageConfig;
  online(): boolean;
  history: TextHistory;
  prepare?: (file: Blob) => Promise<PreparedImage>;
  readClipboard?: () => Promise<ClipboardContent>;
}

export interface ReadController {
  readonly store: Store<ReadState>;
  setText(text: string): void;
  /** Prepare and append images in the order given. Resolves when they are in. */
  addFiles(files: Blob[]): Promise<void>;
  removeImage(id: string): void;
  paste(): Promise<void>;
  submit(): Promise<void>;
  cancel(): void;
  clear(): void;
  openExplain(index: number): void;
  closeExplain(): void;
  /** The thread on screen, for "Reply to this". */
  thread(): { messages: ThreadMessage[]; sessionId: string } | null;
}

export const INITIAL_READ_STATE: ReadState = {
  text: '',
  images: [],
  preparing: 0,
  notice: null,
  busy: false,
  error: null,
  result: null,
  explain: null,
};

/** Images the app can try to decode. An empty type is let through: decoding decides. */
export function isImageFile(file: Blob): boolean {
  return file.type === '' || file.type.startsWith('image/');
}

const offlineError = () => describeError(new GeminiError('offline', 'The device is offline'));

export function createReadController(deps: ReadDeps): ReadController {
  const store = createStore<ReadState>(INITIAL_READ_STATE);
  const latest = createLatestOnly();
  const prepare = deps.prepare ?? ((file: Blob) => prepareImage(file));
  const clipboardReader = deps.readClipboard ?? readClipboard;

  /** Bumped by Clear so images still being prepared are dropped. */
  let generation = 0;
  let imageQueue: Promise<void> = Promise.resolve();
  const glossCache = new Map<string, GlossItem[]>();
  const glossInFlight = new Map<string, Promise<GlossItem[]>>();

  function addFiles(files: Blob[]): Promise<void> {
    const images = files.filter(isImageFile);
    if (images.length === 0) {
      if (files.length > 0) store.set({ notice: 'Only images can be added.' });
      return imageQueue;
    }
    const gen = generation;
    store.update((s) => ({ ...s, preparing: s.preparing + images.length, notice: null }));
    imageQueue = imageQueue.then(async () => {
      let failed = 0;
      let skipped = 0;
      for (const file of images) {
        if (gen !== generation) return;
        if (store.get().images.length >= MAX_IMAGES) {
          skipped += 1;
          store.update((s) => ({ ...s, preparing: s.preparing - 1 }));
          continue;
        }
        try {
          const prepared = await prepare(file);
          if (gen !== generation) return;
          const image: ReadImage = {
            id: newId(),
            input: prepared.input,
            source: file,
            thumbnail: prepared.thumbnail,
            width: prepared.width,
            height: prepared.height,
          };
          store.update((s) => ({ ...s, images: [...s.images, image], preparing: s.preparing - 1 }));
        } catch {
          if (gen !== generation) return;
          failed += 1;
          store.update((s) => ({ ...s, preparing: s.preparing - 1 }));
        }
      }
      const notices: string[] = [];
      if (failed === 1) notices.push(IMAGE_READ_MESSAGE);
      if (failed > 1) notices.push(`${failed} images could not be read.`);
      if (skipped > 0) notices.push(`Up to ${MAX_IMAGES} screenshots at a time: ${skipped} not added.`);
      if (notices.length > 0) store.set({ notice: notices.join(' ') });
    });
    return imageQueue;
  }

  async function submit(): Promise<void> {
    const s = store.get();
    if (s.busy || s.preparing > 0) return;
    const text = s.text.trim();
    const useImages = s.images.length > 0;
    if (!useImages && !text) return;
    if (!deps.online()) {
      store.set({ error: offlineError() });
      return;
    }
    let gemini: GeminiService;
    try {
      gemini = deps.gemini();
    } catch (error) {
      store.set({ error: describeError(error) });
      return;
    }
    const partner = deps.partner();
    const ticket = latest.start();
    store.set({ busy: true, error: null, notice: null });
    try {
      let data: ReadResult;
      if (useImages) {
        const inputs = await fitBudget(s.images.map((image) => ({ input: image.input, source: image.source })));
        if (!ticket.isCurrent()) return;
        data = await gemini.readScreenshots(inputs, { partner, signal: ticket.signal });
      } else {
        data = await gemini.readText(text, { partner, signal: ticket.signal });
      }
      if (!ticket.isCurrent()) return;
      const input = useImages ? 'screenshots' : 'text';
      const sessionId = deps.history.recordRead(input, data, partner.code);
      glossCache.clear();
      glossInFlight.clear();
      store.set({ busy: false, result: { id: newId(), data, partner, input, sessionId }, explain: null });
    } catch (error) {
      if (!ticket.isCurrent()) return;
      if (error instanceof ImagesTooLargeError) {
        store.set({ busy: false, notice: error.message });
        return;
      }
      const shown = describeError(error);
      store.set({ busy: false, error: shown.kind === 'aborted' ? null : shown });
    }
  }

  function isShowing(resultId: string, index: number): boolean {
    const s = store.get();
    return s.result?.id === resultId && s.explain?.index === index;
  }

  function openExplain(index: number): void {
    const result = store.get().result;
    const message = result?.data.messages[index];
    if (!result || !message) return;
    const key = `${result.id}:${index}`;
    const cached = glossCache.get(key);
    if (cached) {
      store.set({ explain: { index, status: 'done', items: cached, error: null } });
      return;
    }
    if (!glossInFlight.has(key) && !deps.online()) {
      store.set({ explain: { index, status: 'error', items: [], error: offlineError() } });
      return;
    }
    store.set({ explain: { index, status: 'loading', items: [], error: null } });
    let pending = glossInFlight.get(key);
    if (!pending) {
      try {
        pending = deps.gemini().explain(message.original, { partner: result.partner });
      } catch (error) {
        pending = Promise.reject(error);
      }
      glossInFlight.set(key, pending);
      const own = pending;
      own.then(
        (items) => {
          glossCache.set(key, items);
          if (glossInFlight.get(key) === own) glossInFlight.delete(key);
        },
        () => {
          // A failure is not cached: opening the message again retries.
          if (glossInFlight.get(key) === own) glossInFlight.delete(key);
        },
      );
    }
    pending.then(
      (items) => {
        if (isShowing(result.id, index)) store.set({ explain: { index, status: 'done', items, error: null } });
      },
      (error: unknown) => {
        if (isShowing(result.id, index)) {
          store.set({ explain: { index, status: 'error', items: [], error: describeError(error) } });
        }
      },
    );
  }

  return {
    store,
    setText(text) {
      store.set({ text });
    },
    addFiles,
    removeImage(id) {
      store.update((s) => ({ ...s, images: s.images.filter((image) => image.id !== id), notice: null }));
    },
    async paste() {
      const content = await clipboardReader();
      switch (content.kind) {
        case 'images':
          await addFiles(content.files);
          break;
        case 'text':
          store.update((s) => ({ ...s, text: s.text ? `${s.text}\n${content.text}` : content.text, notice: null }));
          break;
        case 'empty':
          store.set({ notice: 'The clipboard is empty.' });
          break;
        case 'refused':
          store.set({ notice: PASTE_HINT });
          break;
      }
    },
    submit,
    cancel() {
      latest.cancel();
      store.set({ busy: false });
    },
    clear() {
      latest.cancel();
      generation += 1;
      glossCache.clear();
      glossInFlight.clear();
      store.set({ ...INITIAL_READ_STATE });
    },
    openExplain,
    closeExplain() {
      store.set({ explain: null });
    },
    thread() {
      const result = store.get().result;
      return result ? { messages: result.data.messages, sessionId: result.sessionId } : null;
    },
  };
}
