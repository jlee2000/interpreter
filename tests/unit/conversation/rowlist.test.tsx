// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ConversationRow } from '../../../src/contracts';
import { TID } from '../../../src/core/testids';
import { RowList } from '../../../src/features/conversation/RowList';
import { latestToPartner } from '../../../src/features/conversation/rows';

function row(id: string, at: number, targetLanguage = 'ja'): ConversationRow {
  return {
    id,
    at,
    sourceLanguage: targetLanguage === 'ja' ? 'en' : 'ja',
    targetLanguage,
    original: `original ${id}`,
    translation: `translation ${id}`,
    final: true,
  };
}

describe('latestToPartner', () => {
  it('picks the latest row by at whose target is the partner language, whatever the list order', () => {
    const rows = [row('b', 3000), row('a', 1000), row('home', 9000, 'en'), row('c', 2000)];
    expect(latestToPartner(rows, 'ja')?.id).toBe('b');
  });

  it('breaks a tie on at with the later row in the list, and skips rows with no translation yet', () => {
    const empty = { ...row('empty', 5000), translation: '  ' };
    expect(latestToPartner([row('x', 1000), row('y', 1000), empty], 'ja')?.id).toBe('y');
    expect(latestToPartner([row('home', 1000, 'en')], 'ja')).toBeNull();
  });
});

// happy-dom has no layout. Give every row 100 px in DOM order and a 300 px tall list.
const ROW_HEIGHT = 100;
const VIEW_HEIGHT = 300;

function stubLayout() {
  let scrollTop = 0;
  const list = () => screen.getByTestId(TID.convRows);
  const rowElements = () => Array.from(list().querySelectorAll<HTMLElement>('[data-row-id]'));
  const contentHeight = () => rowElements().length * ROW_HEIGHT;
  const clamp = (value: number) => Math.max(0, Math.min(value, contentHeight() - VIEW_HEIGHT));

  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const index = rowElements().indexOf(this);
    const top = index < 0 ? 0 : index * ROW_HEIGHT - scrollTop;
    const height = index < 0 ? VIEW_HEIGHT : ROW_HEIGHT;
    return { top, bottom: top + height, left: 0, right: 390, width: 390, height, x: 0, y: top, toJSON: () => ({}) };
  });

  const attach = () => {
    Object.defineProperty(list(), 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = clamp(value);
      },
    });
    Object.defineProperty(list(), 'scrollHeight', { configurable: true, get: contentHeight });
    Object.defineProperty(list(), 'clientHeight', { configurable: true, get: () => VIEW_HEIGHT });
  };

  return {
    attach,
    scrollTo(value: number) {
      scrollTop = clamp(value);
      fireEvent.scroll(list());
    },
    get scrollTop() {
      return scrollTop;
    },
    /** The id of the row at the top of the view and how far its top is from the view's top. */
    topRow() {
      for (const [index, element] of rowElements().entries()) {
        const top = index * ROW_HEIGHT - scrollTop;
        if (top + ROW_HEIGHT > 0) return { id: element.dataset.rowId, offset: top };
      }
      return null;
    },
    maxScroll: () => contentHeight() - VIEW_HEIGHT,
  };
}

function renderList(rows: ConversationRow[]) {
  const props = { partnerCode: 'ja', showReadings: false, empty: <p>empty</p> };
  const view = render(<RowList rows={rows} {...props} />);
  return { rerender: (next: ConversationRow[]) => view.rerender(<RowList rows={next} {...props} />) };
}

const tenRows = () => Array.from({ length: 10 }, (_, index) => row(`r${index}`, (index + 1) * 1000));

describe('RowList scrolling', () => {
  afterEach(() => cleanup());

  it('stays pinned to the end when a late row is inserted above the bottom', () => {
    const layout = stubLayout();
    const rows = tenRows();
    const { rerender } = renderList([rows[0]!]);
    layout.attach();
    rerender(rows);
    expect(layout.scrollTop).toBe(layout.maxScroll());

    // r-late began between r1 and r2 but arrives last; the newest row r9 must stay in view.
    const withLate = [...rows.slice(0, 2), row('r-late', 2500), ...rows.slice(2)];
    rerender(withLate);
    expect(layout.scrollTop).toBe(layout.maxScroll());
    const last = screen.getAllByTestId(TID.convRow).at(-1);
    expect(last?.dataset.rowId).toBe('r9');
    expect(screen.queryByRole('button', { name: 'Jump to latest' })).toBeNull();
  });

  it('does not move the view when the user has scrolled up and a row is inserted above', () => {
    const layout = stubLayout();
    const rows = tenRows();
    const { rerender } = renderList([rows[0]!]);
    layout.attach();
    rerender(rows);

    act(() => layout.scrollTo(350)); // r3 at the top, 50 px of it scrolled out of view
    expect(layout.topRow()).toEqual({ id: 'r3', offset: -50 });
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy();

    rerender([...rows.slice(0, 1), row('r-late', 1500), ...rows.slice(1)]);
    expect(layout.topRow()).toEqual({ id: 'r3', offset: -50 });
    expect(layout.scrollTop).toBe(450);

    // A row inserted below the view changes nothing on screen either.
    rerender([...rows.slice(0, 1), row('r-late', 1500), ...rows.slice(1, 8), row('r-later', 8500), ...rows.slice(8)]);
    expect(layout.topRow()).toEqual({ id: 'r3', offset: -50 });
    expect(screen.getByRole('button', { name: 'Jump to latest' })).toBeTruthy();
  });

  it('jumps to the newest row and follows again', () => {
    const layout = stubLayout();
    const rows = tenRows();
    const { rerender } = renderList([rows[0]!]);
    layout.attach();
    rerender(rows);
    act(() => layout.scrollTo(0));
    fireEvent.click(screen.getByRole('button', { name: 'Jump to latest' }));
    expect(layout.scrollTop).toBe(layout.maxScroll());
    rerender([...rows, row('r10', 11_000)]);
    expect(layout.scrollTop).toBe(layout.maxScroll());
  });
});
