// DOM measurements that prove every bubble in a rendered fixture is fully visible,
// on the correct side, and shows exactly the recorded text.

import type { Page } from '@playwright/test';
import type { ScreenSpec } from './conversations';
import { messagesOf } from './features';

export const WIDTH = 390;
export const HEIGHT = 844;
export const SCALE = 3;

/** A "me" bubble must hug the right edge and a "them" bubble the left edge, so the side is unambiguous. */
const ME_MIN_RIGHT = WIDTH - 30;
const ME_MIN_LEFT = 90;
const THEM_MAX_LEFT = 60;
const THEM_MAX_RIGHT = WIDTH - 60;

interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface Measurement {
  list: Box;
  listScrollHeight: number;
  listClientHeight: number;
  docScrollWidth: number;
  bubbles: Array<{
    index: number;
    side: string;
    text: string;
    box: Box;
    scrollWidth: number;
    clientWidth: number;
  }>;
}

export async function measure(page: Page): Promise<Measurement> {
  // Only anonymous inline callbacks in here: tsx wraps named functions in a
  // `__name` helper that does not exist inside the page.
  return page.evaluate(() => {
    const list = document.querySelector('.messages');
    if (!list) throw new Error('no .messages element');
    const listRect = list.getBoundingClientRect();
    const bubbles = [...document.querySelectorAll<HTMLElement>('.bubble')].map((el) => {
      const r = el.getBoundingClientRect();
      return {
        index: Number(el.dataset.index),
        side: el.dataset.side ?? '',
        text: el.textContent ?? '',
        box: { top: r.top, bottom: r.bottom, left: r.left, right: r.right },
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });
    return {
      list: { top: listRect.top, bottom: listRect.bottom, left: listRect.left, right: listRect.right },
      listScrollHeight: list.scrollHeight,
      listClientHeight: list.clientHeight,
      docScrollWidth: document.documentElement.scrollWidth,
      bubbles,
    };
  });
}

export function checkLayout(spec: ScreenSpec, m: Measurement): string[] {
  const errors: string[] = [];
  const messages = messagesOf(spec);
  const where = (i: number) => `${spec.id} message ${i}`;

  if (m.docScrollWidth > WIDTH) errors.push(`${spec.id}: page is ${m.docScrollWidth}px wide`);
  if (m.listScrollHeight > m.listClientHeight + 0.5) {
    errors.push(`${spec.id}: message list overflows (${m.listScrollHeight} > ${m.listClientHeight})`);
  }
  if (m.bubbles.length !== messages.length) {
    errors.push(`${spec.id}: ${m.bubbles.length} bubbles rendered for ${messages.length} messages`);
  }

  m.bubbles.forEach((b, i) => {
    const msg = messages[i];
    if (!msg) return;
    if (b.index !== i) errors.push(`${where(i)}: rendered out of order`);
    if (b.side !== msg.side) errors.push(`${where(i)}: side ${b.side}, expected ${msg.side}`);
    if (b.text !== msg.text) errors.push(`${where(i)}: rendered text differs from the recorded text`);
    if (b.box.top < m.list.top - 0.5 || b.box.bottom > m.list.bottom + 0.5) {
      errors.push(`${where(i)}: clipped vertically (${b.box.top.toFixed(1)}..${b.box.bottom.toFixed(1)})`);
    }
    if (b.box.left < 0 || b.box.right > WIDTH) errors.push(`${where(i)}: outside the viewport horizontally`);
    if (b.scrollWidth > b.clientWidth + 1) errors.push(`${where(i)}: text overflows its bubble`);
    if (msg.side === 'me' && (b.box.right < ME_MIN_RIGHT || b.box.left < ME_MIN_LEFT)) {
      errors.push(`${where(i)}: "me" bubble not clearly on the right (${b.box.left}..${b.box.right})`);
    }
    if (msg.side === 'them' && (b.box.left > THEM_MAX_LEFT || b.box.right > THEM_MAX_RIGHT)) {
      errors.push(`${where(i)}: "them" bubble not clearly on the left (${b.box.left}..${b.box.right})`);
    }
    const prev = m.bubbles[i - 1];
    if (prev && b.box.top < prev.box.bottom - 0.5) errors.push(`${where(i)}: overlaps the previous bubble`);
  });

  return errors;
}

export function checkSpec(spec: ScreenSpec): string[] {
  const errors: string[] = [];
  const messages = messagesOf(spec);
  if (messages.length < 4 || messages.length > 9) {
    errors.push(`${spec.id}: ${messages.length} messages, expected 4 to 9`);
  }
  if (!messages.some((x) => x.side === 'me') || !messages.some((x) => x.side === 'them')) {
    errors.push(`${spec.id}: both sides must appear`);
  }
  messages.forEach((x, i) => {
    if (!x.text.trim() || !x.referenceEnglish.trim()) errors.push(`${spec.id} message ${i}: empty field`);
  });
  return errors;
}
