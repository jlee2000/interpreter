// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TID } from '../../../src/core/testids';
import { HistoryScreen } from '../../../src/features/history';
import { createHistoryStore, sessionToMarkdown } from '../../../src/features/history/store';
import { createFakeServices, renderWithServices } from '../settings/fake-services';
import { conversationSession, textSession } from './sessions';

let counter = 0;
const freshStore = () => createHistoryStore({ dbName: `history-screen-${++counter}-${Date.now()}` });

const startOfToday = () => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function renderHistory(store = freshStore()) {
  const { services } = createFakeServices({ history: store });
  const user = userEvent.setup();
  renderWithServices(<HistoryScreen />, services);
  return { user, store, services };
}

describe('History screen: list', () => {
  it('shows an empty state and no Delete all when nothing is saved', async () => {
    await renderHistory();
    expect(await screen.findByTestId(TID.historyEmpty)).toBeTruthy();
    expect(screen.getByTestId(TID.screenHistory)).toBeTruthy();
    expect(screen.queryByTestId(TID.historyDeleteAll)).toBeNull();
    expect(screen.queryByTestId(TID.historyList)).toBeNull();
  });

  it('groups sessions under Today, Yesterday and older dates, newest first', async () => {
    const store = freshStore();
    const today = startOfToday();
    await store.put(conversationSession({ id: 'today', updatedAt: today + 60_000, title: 'Today talk' }));
    await store.put(textSession({ id: 'yesterday', updatedAt: today - 3_600_000, title: 'Yesterday text' }));
    await store.put(textSession({ id: 'old', updatedAt: today - 10 * 86_400_000, title: 'Old text' }));
    await renderHistory(store);

    const list = await screen.findByTestId(TID.historyList);
    const headings = within(list)
      .getAllByRole('heading')
      .map((heading) => heading.textContent);
    expect(headings.slice(0, 2)).toEqual(['Today', 'Yesterday']);
    expect(headings).toHaveLength(3);
    expect(headings[2]).not.toMatch(/Today|Yesterday/);

    const items = within(list).getAllByTestId(TID.historyItem);
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Today talk'),
      expect.stringContaining('Yesterday text'),
      expect.stringContaining('Old text'),
    ]);
    expect(items[0]?.textContent).toContain('Conversation');
    expect(items[0]?.textContent).toContain('2 entries');
    expect(items[1]?.textContent).toContain('Text');
    expect(items[0]?.tagName).toBe('BUTTON');
    expect(items[0]?.getAttribute('type')).toBe('button');
  });

  it('re-renders when the store changes', async () => {
    const { store } = await renderHistory();
    await screen.findByTestId(TID.historyEmpty);
    await act(() => store.put(textSession({ id: 'new', title: 'Just arrived' })));
    expect(await screen.findByText('Just arrived')).toBeTruthy();
    expect(screen.queryByTestId(TID.historyEmpty)).toBeNull();
  });

  it('says history will not be kept when the store is not persistent', async () => {
    await renderHistory(createHistoryStore({ memoryOnly: true }));
    expect(await screen.findByText(/history is kept only until the app closes/i)).toBeTruthy();
  });

  it('shows no such note for a persistent store', async () => {
    await renderHistory();
    await screen.findByTestId(TID.historyEmpty);
    expect(screen.queryByText(/kept only until the app closes/i)).toBeNull();
  });

  it('deletes all only after an in-app confirmation', async () => {
    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal('confirm', confirmSpy);
    const store = freshStore();
    await store.put(textSession({ id: 'a' }));
    await store.put(conversationSession({ id: 'b' }));
    const { user } = await renderHistory(store);

    await user.click(await screen.findByTestId(TID.historyDeleteAll));
    expect(screen.getByRole('alertdialog')).toBeTruthy();
    await user.click(screen.getByTestId(TID.confirmNo));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(await store.list()).toHaveLength(2);

    await user.click(screen.getByTestId(TID.historyDeleteAll));
    await user.click(screen.getByTestId(TID.confirmYes));
    expect(await screen.findByTestId(TID.historyEmpty)).toBeTruthy();
    expect(await store.list()).toEqual([]);
    expect(confirmSpy).not.toHaveBeenCalled();
  });
});

describe('History screen: detail', () => {
  it('opens a conversation and renders its rows with direction labels, then goes back', async () => {
    const store = freshStore();
    await store.put(conversationSession());
    const { user } = await renderHistory(store);

    await user.click(await screen.findByTestId(TID.historyItem));
    const detail = await screen.findByTestId(TID.historyDetail);
    await within(detail).findByText('Where is the station?');
    expect(within(detail).getByText('EN → JA')).toBeTruthy();
    expect(within(detail).getByText('JA → EN')).toBeTruthy();
    expect(within(detail).getByText('駅はどこですか？')).toBeTruthy();
    expect(within(detail).getByText('Eki wa doko desu ka?')).toBeTruthy();
    expect(within(detail).getByText(/Two-way/)).toBeTruthy();
    expect(within(detail).getByText('駅はどこですか？').getAttribute('lang')).toBe('ja');

    await user.click(screen.getByTestId(TID.historyBack));
    expect(await screen.findByTestId(TID.historyList)).toBeTruthy();
    expect(screen.queryByTestId(TID.historyDetail)).toBeNull();
  });

  it('renders Read results and replies readably', async () => {
    const store = freshStore();
    await store.put(textSession());
    const { user } = await renderHistory(store);

    await user.click(await screen.findByTestId(TID.historyItem));
    const detail = await screen.findByTestId(TID.historyDetail);
    await within(detail).findByText('A friend asks about plans for tomorrow.');
    expect(within(detail).getByText('ひまなら遊ぼうよ')).toBeTruthy();
    expect(within(detail).getByText("If you're free, let's hang out")).toBeTruthy();
    expect(within(detail).getByText('Note: Casual and friendly.')).toBeTruthy();
    expect(within(detail).getByText('Sure, I am free after noon.')).toBeTruthy();
    expect(within(detail).getByText('いいよ、お昼から空いてるよ。')).toBeTruthy();
    expect(within(detail).getByText("Sure, I'm free from noon.")).toBeTruthy();
    expect(within(detail).getByText('Reply · Casual')).toBeTruthy();
  });

  it('exports Markdown into a read-only textarea with Copy and a download link', async () => {
    const store = freshStore();
    const session = textSession();
    await store.put(session);
    const { user } = await renderHistory(store);

    await user.click(await screen.findByTestId(TID.historyItem));
    const exportButton = await screen.findByTestId(TID.historyExport);
    expect(exportButton.dataset.exported).toBeUndefined();
    expect(screen.queryByTestId(TID.historyExportText)).toBeNull();

    await user.click(exportButton);
    const text = screen.getByTestId(TID.historyExportText) as HTMLTextAreaElement;
    expect(text.tagName).toBe('TEXTAREA');
    expect(text.readOnly).toBe(true);
    expect(text.value).toBe(sessionToMarkdown(session));
    expect(exportButton.dataset.exported).toBe('true');

    // happy-dom has no navigator.share, so a Blob download link is offered instead.
    const link = screen.getByRole('link', { name: /download/i });
    expect(link.getAttribute('href')).toMatch(/^blob:/);
    expect(link.getAttribute('download')).toBe('interpreter-text-2026-12-21-0905.md');
    expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(await screen.findByText('Copied.')).toBeTruthy();
    expect(await navigator.clipboard.readText()).toBe(sessionToMarkdown(session));
  });

  it('falls back to execCommand when the Clipboard API refuses', async () => {
    const store = freshStore();
    await store.put(textSession());
    const { user } = await renderHistory(store);
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new DOMException('denied', 'NotAllowedError'));
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true });
    try {
      await user.click(await screen.findByTestId(TID.historyItem));
      await user.click(await screen.findByTestId(TID.historyExport));
      await user.click(screen.getByRole('button', { name: 'Copy' }));
      expect(await screen.findByText('Copied.')).toBeTruthy();
      expect(execCommand).toHaveBeenCalledWith('copy');
      // The hidden helper textarea is gone again; only the export textarea remains.
      expect(document.querySelectorAll('textarea')).toHaveLength(1);
    } finally {
      Reflect.deleteProperty(document, 'execCommand');
    }
  });

  it('offers Share where navigator.share exists', async () => {
    const share = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    try {
      const store = freshStore();
      const session = conversationSession();
      await store.put(session);
      const { user } = await renderHistory(store);

      await user.click(await screen.findByTestId(TID.historyItem));
      await user.click(await screen.findByTestId(TID.historyExport));
      expect(screen.queryByRole('link', { name: /download/i })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Share' }));
      expect(share).toHaveBeenCalledWith({
        title: 'interpreter-conversation-2026-12-22-2130.md',
        text: sessionToMarkdown(session),
      });
    } finally {
      Reflect.deleteProperty(navigator, 'share');
    }
  });

  it('deletes one session after confirmation and returns to the list', async () => {
    const store = freshStore();
    await store.put(textSession({ id: 'keep', title: 'Keep me', updatedAt: 1000 }));
    await store.put(conversationSession({ id: 'drop', title: 'Drop me', updatedAt: 2000 }));
    const { user } = await renderHistory(store);

    await user.click((await screen.findAllByTestId(TID.historyItem))[0] as HTMLElement);
    await user.click(await screen.findByTestId(TID.historyDelete));
    await user.click(screen.getByTestId(TID.confirmNo));
    expect(screen.getByTestId(TID.historyDetail)).toBeTruthy();
    expect(await store.get('drop')).toBeDefined();

    await user.click(screen.getByTestId(TID.historyDelete));
    await user.click(screen.getByTestId(TID.confirmYes));
    await screen.findByTestId(TID.historyList);
    await waitFor(() => expect(screen.getAllByTestId(TID.historyItem)).toHaveLength(1));
    expect(screen.getByText('Keep me')).toBeTruthy();
    expect(screen.queryByText('Drop me')).toBeNull();
    expect(await store.get('drop')).toBeUndefined();
  });

  it('says so when the open session disappears', async () => {
    const store = freshStore();
    await store.put(textSession());
    const { user } = await renderHistory(store);
    await user.click(await screen.findByTestId(TID.historyItem));
    await screen.findByText('A friend asks about plans for tomorrow.');
    await act(() => store.delete('text-1'));
    expect(await screen.findByText(/no longer saved/i)).toBeTruthy();
  });
});
