// AT-8: layout in WebKit at 390 by 844 with capture and network mocked.
// For every state, in light and dark: no horizontal overflow, tap targets at least 44 by 44,
// safe areas respected with iPhone insets simulated, and a screenshot in docs/screens/.
//
// Run: npx playwright test --project=at8

import type { Page } from '@playwright/test';
import { demoContent } from '../../../src/app/demo/content';
import { DEFAULT_PARTNER } from '../../../src/config/languages';
import { TID } from '../../../src/core/testids';
import {
  checkState,
  expect,
  IPHONE_INSETS,
  measure,
  openApp,
  SCHEMES,
  STABLE_CONTEXT,
  test,
  tid,
  type Scheme,
} from './helpers';

// Service workers are blocked here so request interception is exact (Playwright's advice);
// the worker itself is covered by pwa.spec.ts. Locale and time zone are pinned so every
// screenshot is byte-identical from run to run (the clock is frozen in openApp).
test.use({ serviceWorkers: 'block', ...STABLE_CONTEXT });

// Every state waits for its final form by test ID, never for a length of time.
const DEMO = demoContent(DEFAULT_PARTNER);

const READ_INPUT = '明日のランチ、まだ大丈夫？\nうん、大丈夫だよ！何時がいい？\n12時半に駅の改札前でどう？';
const REPLY_INPUT = "Thanks, I'll be there at 12:30.";

/**
 * Starts the demo conversation and waits until its script has played out: every row final and
 * the engine back to listening. The demo engine says nothing more after that, so the screen holds
 * still while it is measured and photographed, and the conversation is still running.
 */
async function conversationRunning(page: Page, scheme: Scheme) {
  await openApp(page, { scheme, demo: true, tab: 'conversation' });
  await tid(page, TID.convStart).click();
  await expect(tid(page, TID.convStart)).toHaveAttribute('aria-pressed', 'true');
  const rows = DEMO.dialogue.length;
  await expect(page.locator(`[data-testid="${TID.convRow}"][data-final="true"]`)).toHaveCount(rows, { timeout: 30_000 });
  await expect(tid(page, TID.convRow)).toHaveCount(rows);
  await expect(tid(page, TID.convStatus)).toContainText('Listening');
}

async function readResult(page: Page, scheme: Scheme) {
  await openApp(page, { scheme, demo: true, tab: 'text' });
  await tid(page, TID.textTabRead).click();
  await tid(page, TID.readInput).fill(READ_INPUT);
  await tid(page, TID.readSubmit).click();
  await expect(tid(page, TID.readResult)).toBeVisible();
  await expect(tid(page, TID.readGist)).toBeVisible();
  await expect(tid(page, TID.readMessage)).toHaveCount(DEMO.read.messages.length);
  await expect(tid(page, TID.readBusy)).toHaveCount(0);
}

async function historyList(page: Page, scheme: Scheme) {
  await openApp(page, { scheme, demo: true, tab: 'history' });
  await expect(tid(page, TID.historyList)).toBeVisible();
  await expect(tid(page, TID.historyItem)).toHaveCount(3);
}

const STATES: ReadonlyArray<{ state: string; title: string; reach: (page: Page, scheme: Scheme) => Promise<void> }> = [
  {
    state: 'conversation-idle',
    title: 'Conversation, idle',
    reach: async (page, scheme) => {
      await openApp(page, { scheme, demo: true, tab: 'conversation' });
      await expect(tid(page, TID.screenConversation)).toBeVisible();
      await expect(tid(page, TID.convStart)).toBeVisible();
      await expect(tid(page, TID.convStatus)).toBeVisible();
    },
  },
  {
    state: 'conversation-running',
    title: 'Conversation, running with at least three rows',
    reach: (page, scheme) => conversationRunning(page, scheme),
  },
  {
    state: 'conversation-show',
    title: 'Conversation, the "show to the other person" view',
    reach: async (page, scheme) => {
      await conversationRunning(page, scheme);
      await tid(page, TID.convShow).click();
      await expect(tid(page, TID.convShowView)).toBeVisible();
      await expect(tid(page, TID.convShowText)).toBeVisible();
    },
  },
  {
    state: 'read-empty',
    title: 'Text, Read, empty',
    reach: async (page, scheme) => {
      await openApp(page, { scheme, demo: true, tab: 'text' });
      await expect(tid(page, TID.screenText)).toBeVisible();
      await tid(page, TID.textTabRead).click();
      await expect(tid(page, TID.readInput)).toBeVisible();
      await expect(tid(page, TID.readSubmit)).toBeVisible();
    },
  },
  {
    state: 'read-result',
    title: 'Text, Read with a result',
    reach: readResult,
  },
  {
    state: 'read-explain',
    title: 'Text, Read, the Explain sheet',
    reach: async (page, scheme) => {
      await readResult(page, scheme);
      await tid(page, TID.readMessage).first().getByTestId(TID.readMessageOriginal).click();
      await expect(tid(page, TID.explainSheet)).toBeVisible();
      await expect(tid(page, TID.explainItem)).toHaveCount(DEMO.explain.items.length);
    },
  },
  {
    state: 'reply-result',
    title: 'Text, Reply with a result and alternatives',
    reach: async (page, scheme) => {
      await openApp(page, { scheme, demo: true, tab: 'text' });
      await tid(page, TID.textTabReply).click();
      await tid(page, TID.replyInput).fill(REPLY_INPUT);
      await tid(page, TID.replySubmit).click();
      await expect(tid(page, TID.replyResult)).toBeVisible();
      await expect(tid(page, TID.replyText)).not.toBeEmpty();
      await expect(tid(page, TID.replyBackTranslation)).not.toBeEmpty();
      await expect(tid(page, TID.replyBackBusy)).toHaveCount(0);
      await tid(page, TID.replyAlternatives).click();
      await expect(tid(page, TID.replyAlternative)).toHaveCount(2);
      // Each alternative fetches its own back-translation: wait until both have arrived.
      await expect(tid(page, TID.replyAlternative).filter({ hasText: 'Translating back…' })).toHaveCount(0);
      await expect(tid(page, TID.replyAlternatives)).toBeEnabled();
      // Bring the alternatives on screen so the picture shows them.
      await tid(page, TID.replyAlternative).last().scrollIntoViewIfNeeded();
    },
  },
  {
    state: 'history-list',
    title: 'History, list',
    reach: historyList,
  },
  {
    state: 'history-detail',
    title: 'History, detail with the export shown',
    reach: async (page, scheme) => {
      await historyList(page, scheme);
      await tid(page, TID.historyItem).first().click();
      await expect(tid(page, TID.historyDetail)).toBeVisible();
      await tid(page, TID.historyExport).click();
      await expect(tid(page, TID.historyExport)).toHaveAttribute('data-exported', 'true');
      await expect(tid(page, TID.historyExportText)).toBeVisible();
      await expect(tid(page, TID.historyExportText)).not.toHaveValue('');
    },
  },
  {
    state: 'settings',
    title: 'Settings',
    reach: async (page, scheme) => {
      await openApp(page, { scheme, demo: true, tab: 'settings' });
      await expect(tid(page, TID.screenSettings)).toBeVisible();
      // In demo mode the key section explains that no key is needed instead of showing the input.
      await expect(tid(page, TID.keyStatus)).toBeVisible();
      await expect(tid(page, TID.settingPartner)).toBeVisible();
      await expect(tid(page, TID.appVersion)).not.toBeEmpty(); // masked in the screenshot
    },
  },
  {
    state: 'no-key',
    title: 'Conversation without demo mode: the no-key notice',
    reach: async (page, scheme) => {
      await openApp(page, { scheme, tab: 'conversation' });
      const conversation = tid(page, TID.screenConversation);
      await expect(conversation).toBeVisible();
      await expect(conversation.getByTestId(TID.noKeyNotice)).toBeVisible();
    },
  },
  {
    state: 'offline',
    title: 'Without demo mode, offline: the offline banner',
    reach: async (page, scheme) => {
      await openApp(page, { scheme, tab: 'conversation' });
      await page.context().setOffline(true);
      await expect(tid(page, TID.offlineBanner)).toBeVisible();
      await expect(tid(page, TID.offlineBanner)).toHaveText('You are offline. Translation needs a connection.');
    },
  },
];

for (const scheme of SCHEMES) {
  test.describe(`AT-8 ${scheme}`, () => {
    for (const { state, title, reach } of STATES) {
      test(`${title} (${scheme})`, async ({ page }) => {
        await reach(page, scheme);
        await checkState(page, state, scheme);
      });
    }
  });
}

test('AT-8 build: viewport-fit=cover, and the CSS uses safe-area insets and dvh', async ({ request }) => {
  const response = await request.get('./');
  expect(response.status()).toBe(200);
  const html = await response.text();
  const viewport = /<meta[^>]+name="viewport"[^>]*>/.exec(html)?.[0] ?? '';
  expect(viewport).toContain('viewport-fit=cover');

  const stylesheets = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"/g)].map((match) => match[1] ?? '');
  expect(stylesheets.length).toBeGreaterThan(0);
  const css = (
    await Promise.all(stylesheets.map(async (href) => (await request.get(new URL(href, response.url()).href)).text()))
  ).join('\n');
  expect(css).toContain('env(safe-area-inset-');
  expect(css).toMatch(/\d+dvh/);
  expect(css).not.toMatch(/(?<![a-z])\d+vh\b/);
});

test('AT-8 self-test: the checks catch overflow, small targets and inset intrusions', async ({ page }) => {
  await openApp(page, { scheme: 'light', demo: true, tab: 'settings' });
  await page.evaluate(() => {
    const add = (html: string) => document.body.insertAdjacentHTML('beforeend', html);
    add('<button data-testid="probe-tiny" style="position:fixed;top:200px;left:20px;width:20px;height:20px">x</button>');
    add('<div data-testid="probe-wide" style="position:fixed;top:300px;left:0;width:500px;height:10px"></div>');
    add('<p data-testid="probe-top" style="position:fixed;top:10px;left:10px;margin:0">top text</p>');
    add('<p data-testid="probe-bottom" style="position:fixed;bottom:4px;left:10px;margin:0">bottom text</p>');
    add('<span class="sr-only" data-testid="probe-hidden" style="position:fixed;top:0">screen reader only</span>');
  });
  const result = await measure(page, IPHONE_INSETS);
  const ids = (offenders: { testId: string | null }[]) => offenders.map((offender) => offender.testId);
  expect(ids(result.smallTargets)).toContain('probe-tiny');
  expect(ids(result.overflow)).toContain('probe-wide');
  expect(ids(result.insetIntrusions)).toEqual(expect.arrayContaining(['probe-top', 'probe-bottom']));
  expect(ids(result.insetIntrusions)).not.toContain('probe-hidden');
});
