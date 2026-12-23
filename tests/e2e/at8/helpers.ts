// Shared helpers for AT-8 (layout in WebKit at 390 by 844). Network to Gemini and microphone
// capture are mocked; every check runs inside the page and returns plain data.

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test as base, expect, type Page } from '@playwright/test';
import type { Tab } from '../../../src/core/navigation';
import { TID } from '../../../src/core/testids';

export const SCREENS_DIR = fileURLToPath(new URL('../../../docs/screens/', import.meta.url));
export type Scheme = 'light' | 'dark';
export const SCHEMES: readonly Scheme[] = ['light', 'dark'];

/** iPhone 15-class insets in portrait. */
export const IPHONE_INSETS = { top: 47, bottom: 34, left: 0, right: 0 } as const;
const INSET_STYLE = `:root{--safe-top:${IPHONE_INSETS.top}px;--safe-bottom:${IPHONE_INSETS.bottom}px;--safe-left:${IPHONE_INSETS.left}px;--safe-right:${IPHONE_INSETS.right}px}`;
const INSET_STYLE_ID = 'at8-iphone-insets';

/**
 * Runs in the page before any script: adds the inset override once the document has a head,
 * before anyone can interact, so every state is reached in iPhone geometry, as on the phone.
 */
function simulateInsets({ css, id }: { css: string; id: string }): void {
  const add = () => {
    if (document.getElementById(id)) return;
    const style = document.createElement('style');
    style.id = id;
    style.textContent = css;
    (document.head ?? document.documentElement).appendChild(style);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', add, { once: true });
  else add();
}

export const MIN_TAP = 44;

/**
 * Everything that would make a screenshot differ between two runs of the same build is pinned:
 * the clock (History shows "Today" and times), the locale and the time zone (time formatting).
 * The instant is 10:30 local time because the time zone is UTC.
 */
export const FROZEN_NOW = new Date('2027-01-15T10:30:00Z');
export const STABLE_CONTEXT = { locale: 'en-US', timezoneId: 'UTC' } as const;
const GEMINI_HOST = /generativelanguage\.googleapis\.com/;

/** Runs in the page before any script: a getUserMedia that never touches a device. */
function stubGetUserMedia(): void {
  const target = window as unknown as { __gumCalls: number };
  target.__gumCalls = 0;
  const fake = () => {
    target.__gumCalls += 1;
    return Promise.resolve(
      typeof MediaStream === 'function' ? new MediaStream() : ({ getTracks: () => [] } as unknown as MediaStream),
    );
  };
  if (navigator.mediaDevices) {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: fake });
  } else {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: fake,
        enumerateDevices: () => Promise.resolve([]),
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      },
    });
  }
}

export interface Guard {
  /** Every request or socket aimed at Gemini. Must stay empty. */
  gemini: string[];
  /** Every request or socket to any host other than the local preview server. Must stay empty. */
  external: string[];
}

/**
 * Every AT-8 test gets the guard automatically: Gemini requests and sockets are aborted and
 * recorded, getUserMedia is stubbed, and the test fails at the end if anything tried to reach
 * Gemini or any other host (nothing may load from a CDN).
 */
export const test = base.extend<{ guard: Guard }>({
  guard: [
    async ({ page, context, baseURL }, use) => {
      const guard: Guard = { gemini: [], external: [] };
      // Any port on the local host is local (pwa.spec.ts runs its own server); a CDN never is.
      const local = new URL(baseURL ?? 'http://localhost:4173/').hostname;
      await context.addInitScript(stubGetUserMedia);
      await context.route(GEMINI_HOST, async (route) => {
        guard.gemini.push(`${route.request().method()} ${route.request().url()}`);
        await route.abort('blockedbyclient');
      });
      await context.routeWebSocket(GEMINI_HOST, (socket) => {
        guard.gemini.push(`WS ${socket.url()}`);
        void socket.close();
      });
      page.on('request', (request) => {
        const url = new URL(request.url());
        if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== local) {
          guard.external.push(`${request.method()} ${request.url()}`);
        }
      });
      page.on('websocket', (socket) => {
        if (new URL(socket.url()).hostname !== local) guard.external.push(`WS ${socket.url()}`);
      });

      await use(guard);

      expect(guard.gemini, 'requests to Gemini (must be none)').toEqual([]);
      expect(guard.external, 'requests to other hosts (must be none)').toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export function tid(page: Page, id: string) {
  return page.getByTestId(id);
}

/** Opens the built app at /interpreter/ in the given colour scheme, with the clock frozen. */
export async function openApp(page: Page, options: { scheme: Scheme; demo?: boolean; tab?: Tab }): Promise<void> {
  // Date.now() and new Date() return FROZEN_NOW from the first script on; timers keep running.
  await page.clock.setFixedTime(FROZEN_NOW);
  await page.addInitScript(simulateInsets, { css: INSET_STYLE, id: INSET_STYLE_ID });
  await page.emulateMedia({ colorScheme: options.scheme });
  const params = new URLSearchParams();
  if (options.demo) params.set('demo', '1');
  if (options.tab) params.set('tab', options.tab);
  const query = params.toString();
  await page.goto(query ? `./?${query}` : './');
  await expect(tid(page, TID.navConversation)).toBeVisible();
}

/** Waits until nothing on screen is loading: no visible spinner and no visible busy indicator. */
export async function waitForQuiet(page: Page): Promise<void> {
  await expect(page.locator('.spinner:visible'), 'spinners still showing').toHaveCount(0);
  for (const id of [TID.readBusy, TID.replyBusy, TID.replyBackBusy]) {
    await expect(page.locator(`[data-testid="${id}"]:visible`), `${id} still showing`).toHaveCount(0);
  }
}

/**
 * Waits for fonts, finite animations and transitions, and for every scroll position to stop
 * changing (a list that follows its newest row, a smooth scroll), then two more frames.
 */
export async function settle(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await document.fonts.ready;
    const finite = document.getAnimations().filter((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return timing !== undefined && timing.iterations !== Infinity && animation.playState === 'running';
    });
    const timeout = new Promise((resolve) => setTimeout(resolve, 2000));
    await Promise.race([Promise.all(finite.map((animation) => animation.finished.catch(() => undefined))), timeout]);

    const positions = () => {
      const parts: string[] = [];
      for (const element of document.querySelectorAll('*')) {
        if (element.scrollTop !== 0 || element.scrollLeft !== 0) parts.push(`${element.scrollTop},${element.scrollLeft}`);
      }
      return parts.join('|');
    };
    let last = positions();
    let calm = 0;
    for (let index = 0; index < 120 && calm < 5; index += 1) {
      await frame();
      const now = positions();
      calm = now === last ? calm + 1 : 0;
      last = now;
    }
    await frame();
    await frame();
  });
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Offender {
  tag: string;
  testId: string | null;
  /** Nearest ancestor's test ID, to locate elements that have none. */
  within: string | null;
  className: string;
  text: string;
  rect: Box;
}

export interface Measurement {
  innerWidth: number;
  innerHeight: number;
  scrollWidth: number;
  bodyScrollWidth: number;
  /** Visible elements whose box extends past the left or right edge of the viewport. */
  overflow: Offender[];
  /** Visible, enabled tap targets smaller than 44 by 44. */
  smallTargets: Offender[];
  /** Interactive elements or text inside the top or bottom inset (only when insets are given). */
  insetIntrusions: Offender[];
  /** Tab bar buttons that end inside the bottom inset (only when insets are given). */
  tabbarInInset: Offender[];
}

/** All checks in one pass inside the page. `insets` enables the safe-area checks. */
export async function measure(page: Page, insets: { top: number; bottom: number } | null): Promise<Measurement> {
  return page.evaluate(
    ({ insets: zone, minTap, navIds }) => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const round = (value: number) => Math.round(value * 10) / 10;
      const TAPPABLE = 'button, a[href], select, input, textarea, [role="button"], [role="switch"], summary';

      const describe = (element: Element, rect: { left: number; top: number; width: number; height: number }) => ({
        tag: element.tagName.toLowerCase(),
        testId: element.getAttribute('data-testid'),
        within: element.parentElement?.closest('[data-testid]')?.getAttribute('data-testid') ?? null,
        className: (element.getAttribute('class') ?? '').slice(0, 80),
        text: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 50),
        rect: { x: round(rect.left), y: round(rect.top), w: round(rect.width), h: round(rect.height) },
      });

      const isShown = (element: Element): boolean => {
        if (!element.isConnected || element.getClientRects().length === 0) return false;
        for (let node: Element | null = element; node; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.visibility === 'hidden' || style.visibility === 'collapse') return false;
          if (Number(style.opacity) === 0) return false;
        }
        return true;
      };

      /** Screen-reader-only content: a 1px box, or clipped away entirely. */
      const isVisuallyHidden = (element: Element): boolean => {
        for (let node: Element | null = element; node; node = node.parentElement) {
          const style = getComputedStyle(node);
          const rect = node.getBoundingClientRect();
          if (style.overflow !== 'visible' && (rect.width <= 1 || rect.height <= 1)) return true;
          if (style.clip === 'rect(0px, 0px, 0px, 0px)' || style.clipPath === 'inset(50%)') return true;
        }
        return false;
      };

      const inHorizontalScroller = (element: Element): boolean => {
        for (let node = element.parentElement; node; node = node.parentElement) {
          const overflowX = getComputedStyle(node).overflowX;
          if ((overflowX === 'auto' || overflowX === 'scroll') && node !== document.documentElement && node !== document.body) {
            return true;
          }
        }
        return false;
      };

      /** The part of `rect` not clipped away by scroll containers or the viewport. */
      const visiblePart = (
        rect: { left: number; top: number; right: number; bottom: number },
        start: Element | null,
        subjectIsFixed: boolean,
      ) => {
        let { left, top, right, bottom } = rect;
        if (!subjectIsFixed) {
          for (let node = start; node && node !== document.documentElement; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
              // Overflow clips at the padding box: the border box minus the borders.
              const clip = node.getBoundingClientRect();
              left = Math.max(left, clip.left + (parseFloat(style.borderLeftWidth) || 0));
              top = Math.max(top, clip.top + (parseFloat(style.borderTopWidth) || 0));
              right = Math.min(right, clip.right - (parseFloat(style.borderRightWidth) || 0));
              bottom = Math.min(bottom, clip.bottom - (parseFloat(style.borderBottomWidth) || 0));
            }
            if (style.position === 'fixed') break;
          }
        }
        left = Math.max(left, 0);
        top = Math.max(top, 0);
        right = Math.min(right, vw);
        bottom = Math.min(bottom, vh);
        if (right - left < 1 || bottom - top < 1) return null;
        return { left, top, right, bottom, width: right - left, height: bottom - top };
      };

      /** The element a tap actually lands on: for a native checkbox, radio or file input in a label, the label. */
      const tapTargetOf = (element: Element): Element | null => {
        if (element instanceof HTMLInputElement) {
          if (element.type === 'hidden') return null;
          if (['checkbox', 'radio', 'file'].includes(element.type)) {
            const label = element.closest('label') ?? element.labels?.[0] ?? null;
            if (label) return label;
          }
        }
        return element;
      };

      const isDisabled = (element: Element) =>
        element.matches(':disabled') || element.getAttribute('aria-disabled') === 'true';

      // 1. Horizontal overflow.
      const overflow = [];
      for (const element of document.body.querySelectorAll('*')) {
        if (element.closest('svg') && element.tagName.toLowerCase() !== 'svg') continue;
        if (!isShown(element)) continue;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rect.left >= -0.5 && rect.right <= vw + 0.5) continue;
        if (inHorizontalScroller(element)) continue;
        overflow.push(describe(element, rect));
      }

      // 2. Tap targets.
      const smallTargets = [];
      const targets = new Set<Element>();
      for (const element of document.querySelectorAll(TAPPABLE)) {
        if (isDisabled(element)) continue;
        const target = tapTargetOf(element);
        if (!target || !isShown(target) || isVisuallyHidden(target)) continue;
        if (targets.has(target)) continue;
        targets.add(target);
        const rect = target.getBoundingClientRect();
        if (rect.width < minTap - 0.5 || rect.height < minTap - 0.5) smallTargets.push(describe(target, rect));
      }

      // 3. Safe areas.
      const insetIntrusions = [];
      const tabbarInInset = [];
      if (zone) {
        const topEdge = zone.top - 0.5;
        const bottomEdge = vh - zone.bottom + 0.5;
        const intrudes = (part: { top: number; bottom: number } | null) =>
          part !== null && (part.top < topEdge || part.bottom > bottomEdge);

        for (const target of targets) {
          const rect = target.getBoundingClientRect();
          const part = visiblePart(rect, target.parentElement, getComputedStyle(target).position === 'fixed');
          if (intrudes(part)) insetIntrusions.push(describe(target, rect));
        }

        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        const range = document.createRange();
        const reported = new Set<Element>();
        while (walker.nextNode()) {
          const node = walker.currentNode;
          if (!(node.textContent ?? '').trim()) continue;
          const parent = node.parentElement;
          if (!parent || parent.closest('script, style, noscript, template, textarea, select, option')) continue;
          if (reported.has(parent) || !isShown(parent) || isVisuallyHidden(parent)) continue;
          range.selectNodeContents(node);
          for (const rect of range.getClientRects()) {
            if (rect.width < 1 || rect.height < 1) continue;
            if (intrudes(visiblePart(rect, parent, false))) {
              reported.add(parent);
              insetIntrusions.push({ ...describe(parent, rect), text: (node.textContent ?? '').trim().slice(0, 50) });
              break;
            }
          }
        }

        for (const id of navIds) {
          const button = document.querySelector(`[data-testid="${id}"]`);
          if (!button) continue;
          const rect = button.getBoundingClientRect();
          if (rect.bottom > bottomEdge) tabbarInInset.push(describe(button, rect));
        }
      }

      return {
        innerWidth: vw,
        innerHeight: vh,
        scrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        overflow,
        smallTargets,
        insetIntrusions,
        tabbarInInset,
      };
    },
    {
      insets,
      minTap: MIN_TAP,
      navIds: [TID.navConversation, TID.navText, TID.navHistory, TID.navSettings],
    },
  );
}

/**
 * The four AT-8 checks for one state. The state was reached with iPhone insets simulated from
 * page load (openApp): overflow, tap targets and safe areas are measured and the screenshot is
 * taken in that geometry. Then the insets are removed and overflow and tap targets are measured
 * again, as on a device without insets. The screenshot is written before any assertion, so a
 * failing state still leaves its picture.
 */
export async function checkState(page: Page, state: string, scheme: Scheme): Promise<void> {
  await waitForQuiet(page);
  await page.evaluate(
    ({ css, id }) => {
      // In case the page was not opened through openApp.
      if (document.getElementById(id)) return;
      const style = document.createElement('style');
      style.id = id;
      style.textContent = css;
      document.head.appendChild(style);
    },
    { css: INSET_STYLE, id: INSET_STYLE_ID },
  );
  await settle(page);
  const iphone = await measure(page, IPHONE_INSETS);

  mkdirSync(SCREENS_DIR, { recursive: true });
  // CSS scale (390 by 844) keeps the committed pictures small; the page itself renders at 3x.
  // `animations: 'disabled'` finishes transitions and resets endless ones (spinners, the listening
  // pulse) to their first frame. The build id in Settings changes with every build: it is masked.
  await page.screenshot({
    path: join(SCREENS_DIR, `${state}-${scheme}.png`),
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
    mask: [tid(page, TID.appVersion)],
    maskColor: '#808080',
  });

  await page.evaluate((id) => document.getElementById(id)?.remove(), INSET_STYLE_ID);
  await settle(page);
  const plain = await measure(page, null);

  for (const [label, result] of [
    ['as rendered', plain],
    ['with iPhone insets', iphone],
  ] as const) {
    expect.soft(result.scrollWidth, `${label}: document scrollWidth must not exceed innerWidth`).toBeLessThanOrEqual(
      result.innerWidth,
    );
    expect.soft(result.bodyScrollWidth, `${label}: body scrollWidth must not exceed innerWidth`).toBeLessThanOrEqual(
      result.innerWidth,
    );
    expect.soft(result.overflow, `${label}: elements past the left or right edge`).toEqual([]);
    expect.soft(result.smallTargets, `${label}: tap targets under ${MIN_TAP} by ${MIN_TAP} CSS px`).toEqual([]);
  }
  expect.soft(iphone.insetIntrusions, 'interactive elements or text inside the top 47 px or bottom 34 px').toEqual([]);
  expect.soft(iphone.tabbarInInset, 'tab bar buttons that end inside the bottom inset').toEqual([]);
}
