import type { Page } from '@playwright/test';
import { TID } from '../../../src/core/testids';
import { similarity } from '../../lib/at';
import { goToTab, openApp, screen } from '../lib/app';
import { buildMicAudio, LIVE_LEAD_SEC, placed, STANDARD_LEAD_SEC, type BuiltAudio } from '../lib/audio';
import {
  describeConversation,
  describeRows,
  expectEngineBadge,
  expectListening,
  expectReadyBeforeSpeech,
  logTimeline,
  msUntilFilePosition,
  readRows,
  spokenLocales,
  tapStart,
  tapStopAndExpectIdle,
  timelineReport,
  waitForDirection,
  waitForFilePosition,
  watchConversation,
  type RowView,
} from '../lib/conversation';
import { expect, test } from '../lib/fixtures';
import { lastOpenedCapture } from '../lib/page-probes';
import { log } from '../lib/secrets';
import { describeScript, looksJapanese, mostlyEnglish } from '../lib/text';

/**
 * AT-7 flows 1, 2, 3 and 10, and a conversation kept in History.
 *
 * The bars here are deliberately loose: a row's original needs a similarity of only 0.6 to the
 * fixture text (AT-4 asks 0.85), and up to two rows per utterance are accepted. Accuracy is
 * measured by AT-4 (Standard engine) and AT-5 (Live engine); AT-7 proves the wiring end to end:
 * the microphone reaches the engine, rows appear in the right direction, the right engine runs,
 * and the controls behave.
 *
 * Each test builds its own microphone file: leading silence long enough for the engine to be
 * listening (lib/audio.ts), the fixture speech, gaps, trailing silence. Waits are on rows and
 * status; the only fixed waits let audio play out. Rows are compared loosely with the fixture
 * text (similarity after normalising), never with exact model wording.
 *
 * API use: Standard two-way 2 calls, Standard in History 1, fallback 1; Live two-way about
 * 70 s of two sessions, Listen about 45 s of one.
 */

const MIN_SIMILARITY = 0.6;
/**
 * Silence between utterances: the end-of-speech wait, the call (measured 1.8 to 5.4 s), the
 * spoken translation and the gate's tail, with room for a slow call: speech that starts while
 * the translation is being spoken is dropped by the half-duplex gate.
 */
const STANDARD_GAP_SEC = 12;
/** The Live model can lag several seconds and two-way playback waits for a pause (D-007). */
const LIVE_GAP_SEC = 18;
/** How long after an utterance ends its row may take to be final. */
const STANDARD_ROW_SEC = 30;
const LIVE_ROW_SEC = 45;

const isPairDirection = (row: RowView) =>
  (row.source === 'ja' && row.target === 'en') || (row.source === 'en' && row.target === 'ja');

/** Start, and check the engine was listening before the first utterance in the file. */
async function startAndExpectReady(page: Page, audio: BuiltAudio, label: string, listenTimeoutMs: number): Promise<number> {
  const tapAt = await tapStart(page);
  await expectListening(page, listenTimeoutMs);
  const ready = await timelineReport(page, tapAt, audio);
  log(
    `${label}: listening ${ready.listeningAfterTapSec?.toFixed(1)} s after the tap, ` +
      `${ready.listeningAfterCaptureSec?.toFixed(1)} s after capture opened (lead silence ${audio.segments[0]?.startSec.toFixed(1)} s)`,
  );
  expectReadyBeforeSpeech(ready, audio, label);
  return tapAt;
}

async function expectSpokenIn(page: Page, translation: string, locale: RegExp, what: string): Promise<void> {
  await expect
    .poll(() => spokenLocales(page, translation), { message: `${what} is spoken`, timeout: 20_000 })
    .not.toHaveLength(0);
  const locales = await spokenLocales(page, translation);
  expect(locales.every((value) => locale.test(value)), `${what} is spoken in the right language: ${locales.join(', ')}`).toBe(true);
}

test('AT-7.1 Two-way on the Standard engine: a Japanese and an English utterance each give a translated row, spoken', async ({
  launch,
}) => {
  test.setTimeout(150_000);
  const label = 'AT-7.1';
  const audio = buildMicAudio('standard-two-way', [
    { silence: STANDARD_LEAD_SEC },
    { fixture: 'ja-question' },
    { silence: STANDARD_GAP_SEC },
    { fixture: 'en-question' },
    { silence: 6 },
  ]);
  const ja = placed(audio, 'ja-question');
  const en = placed(audio, 'en-question');
  const { page } = await launch({ mic: audio, settings: { engine: 'standard', speechOutput: true } });
  await openApp(page);
  await watchConversation(page);
  await expect(page.getByTestId(TID.convModeTwoWay)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(TID.convDirectionAuto)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(TID.convSpeechToggle)).toHaveAttribute('aria-pressed', 'true');
  await expectEngineBadge(page, 'standard');

  const tapAt = await startAndExpectReady(page, audio, label, 15_000);
  try {
    await expectEngineBadge(page, 'standard');
    const toEnglish = await waitForDirection(page, {
      source: 'ja',
      target: 'en',
      segment: ja,
      minSimilarity: MIN_SIMILARITY,
      final: true,
      timeoutMs: await msUntilFilePosition(page, ja.endSec + STANDARD_ROW_SEC),
    });
    expect(mostlyEnglish(toEnglish.translation), `ja->en translation is English (${describeScript(toEnglish.translation)})`).toBe(true);

    const toJapanese = await waitForDirection(page, {
      source: 'en',
      target: 'ja',
      segment: en,
      minSimilarity: MIN_SIMILARITY,
      final: true,
      timeoutMs: await msUntilFilePosition(page, en.endSec + STANDARD_ROW_SEC),
    });
    expect(looksJapanese(toJapanese.translation), `en->ja translation is Japanese (${describeScript(toJapanese.translation)})`).toBe(
      true,
    );

    await expectSpokenIn(page, toEnglish.translation, /^en\b/i, 'the English translation');
    await expectSpokenIn(page, toJapanese.translation, /^ja\b/i, 'the Japanese translation');

    const rows = await readRows(page);
    expect(rows.every(isPairDirection), `every row is ja->en or en->ja:\n${describeRows(rows)}`).toBe(true);
    expect(rows.length, `no extra rows (two utterances):\n${describeRows(rows)}`).toBeLessThanOrEqual(4);
    await expectEngineBadge(page, 'standard');
    log(`${label}: ja->en similarity ${toEnglish.similarity.toFixed(2)}, en->ja similarity ${toJapanese.similarity.toFixed(2)}`);
  } finally {
    await logTimeline(page, label, tapAt, audio).catch(() => undefined);
  }
  await tapStopAndExpectIdle(page);
});

test('AT-7.2 Two-way on the Live engine: rows in both directions become final, with no fallback', async ({ launch }) => {
  test.setTimeout(240_000);
  const label = 'AT-7.2';
  const audio = buildMicAudio('live-two-way', [
    { silence: LIVE_LEAD_SEC },
    { fixture: 'ja-plans' },
    { silence: LIVE_GAP_SEC },
    { fixture: 'en-plans' },
    { silence: 15 },
  ]);
  const ja = placed(audio, 'ja-plans');
  const en = placed(audio, 'en-plans');
  const { page } = await launch({ mic: audio, settings: { engine: 'live', speechOutput: true } });
  await openApp(page);
  await watchConversation(page);
  await expect(page.getByTestId(TID.convModeTwoWay)).toHaveAttribute('aria-pressed', 'true');
  await expectEngineBadge(page, 'live');

  const tapAt = await startAndExpectReady(page, audio, label, 30_000);
  try {
    await expectEngineBadge(page, 'live');
    const toEnglish = await waitForDirection(page, {
      source: 'ja',
      target: 'en',
      segment: ja,
      minSimilarity: MIN_SIMILARITY,
      final: true,
      timeoutMs: await msUntilFilePosition(page, ja.endSec + LIVE_ROW_SEC),
    });
    expect(mostlyEnglish(toEnglish.translation), `ja->en translation is English (${describeScript(toEnglish.translation)})`).toBe(true);

    const toJapanese = await waitForDirection(page, {
      source: 'en',
      target: 'ja',
      segment: en,
      minSimilarity: MIN_SIMILARITY,
      final: true,
      timeoutMs: await msUntilFilePosition(page, en.endSec + LIVE_ROW_SEC),
    });
    expect(looksJapanese(toJapanese.translation), `en->ja translation is Japanese (${describeScript(toJapanese.translation)})`).toBe(
      true,
    );

    const rows = await readRows(page);
    expect(rows.every(isPairDirection), `every row is ja->en or en->ja:\n${describeRows(rows)}`).toBe(true);
    await expectEngineBadge(page, 'live');
    await expect(page.getByTestId(TID.convFallbackBanner), 'Live only: no fallback').toHaveCount(0);
    await expect(page.getByTestId(TID.convError), 'no error').toHaveCount(0);
    log(
      `${label}: ja->en ${toEnglish.rows} row(s), similarity ${toEnglish.similarity.toFixed(2)}; ` +
        `en->ja ${toJapanese.rows} row(s), similarity ${toJapanese.similarity.toFixed(2)}`,
    );
  } finally {
    await logTimeline(page, label, tapAt, audio).catch(() => undefined);
  }
  await tapStopAndExpectIdle(page);
});

test('AT-7.3 Listen: Japanese speech gives ja->en captions, English speech gives nothing', async ({ launch }) => {
  test.setTimeout(200_000);
  const label = 'AT-7.3';
  const audio = buildMicAudio('live-listen', [
    { silence: LIVE_LEAD_SEC },
    { fixture: 'ja-small-talk' },
    { silence: 6 },
    { fixture: 'en-greeting' },
    { silence: 15 },
  ]);
  const ja = placed(audio, 'ja-small-talk');
  const en = placed(audio, 'en-greeting');
  const { page } = await launch({ mic: audio, settings: { engine: 'live' } });
  await openApp(page);
  await watchConversation(page);
  await page.getByTestId(TID.convModeListen).click();
  await expect(page.getByTestId(TID.convModeListen), 'Listen is chosen').toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId(TID.convModeTwoWay)).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId(TID.convSpeechToggle), 'speech starts off in Listen (D-008)').toHaveAttribute('aria-pressed', 'false');
  await expectEngineBadge(page, 'live');

  const tapAt = await startAndExpectReady(page, audio, label, 30_000);
  try {
    const toEnglish = await waitForDirection(page, {
      source: 'ja',
      target: 'en',
      segment: ja,
      minSimilarity: MIN_SIMILARITY,
      final: true,
      timeoutMs: await msUntilFilePosition(page, ja.endSec + LIVE_ROW_SEC),
    });
    expect(mostlyEnglish(toEnglish.translation), `caption is English (${describeScript(toEnglish.translation)})`).toBe(true);

    // Let the English speech play out, and give the engine time to (wrongly) show something for it.
    await waitForFilePosition(page, en.endSec + 15);
    const rows = await readRows(page);
    expect(
      rows.filter((row) => row.source !== 'ja' || row.target !== 'en'),
      `Listen shows ja->en rows only:\n${describeRows(rows)}`,
    ).toEqual([]);
    expect(
      rows.filter((row) => similarity(row.original, en.segment.text) >= 0.5),
      `the English speech gives no row:\n${describeRows(rows)}`,
    ).toEqual([]);
    log(`${label}: ${rows.length} caption row(s), similarity ${toEnglish.similarity.toFixed(2)}`);
  } finally {
    await logTimeline(page, label, tapAt, audio).catch(() => undefined);
  }
  await tapStopAndExpectIdle(page);
});

test('AT-7.10 Automatic fallback: with the Live socket refused, the app switches to Standard and still translates', async ({
  launch,
}) => {
  test.setTimeout(180_000);
  const label = 'AT-7.10';
  // The file starts again when the Standard engine opens the microphone (the harness proves a new
  // capture restarts it), so the lead is the Standard engine's.
  const audio = buildMicAudio('fallback', [{ silence: STANDARD_LEAD_SEC + 1 }, { fixture: 'ja-thanks' }, { silence: 8 }]);
  const ja = placed(audio, 'ja-thanks');
  const { page, context } = await launch({ mic: audio, settings: { engine: 'auto', speechOutput: false } });
  let refused = 0;
  await context.routeWebSocket(/generativelanguage\.googleapis\.com/, (socket) => {
    refused += 1;
    socket.close({ code: 1011, reason: 'Refused by the end-to-end test' });
  });
  await openApp(page);
  await watchConversation(page);
  await expectEngineBadge(page, 'live');

  const tapAt = await tapStart(page);
  try {
    try {
      await expect(page.getByTestId(TID.convFallbackBanner)).toBeVisible({ timeout: 60_000 });
    } catch (cause) {
      throw new Error(
        `No fallback banner within 60 s (${refused} Live socket(s) refused). Screen: ${await describeConversation(page)}`,
        { cause },
      );
    }
    expect(refused, 'the app tried the Live socket first').toBeGreaterThan(0);
    await expectEngineBadge(page, 'standard');
    await expectListening(page, 15_000);

    const capture = await lastOpenedCapture(page);
    log(`${label}: ${refused} Live socket(s) refused; Standard capture opened ${(((capture?.openedAt ?? tapAt) - tapAt) / 1000).toFixed(1)} s after the tap`);
    const toEnglish = await waitForDirection(page, {
      source: 'ja',
      target: 'en',
      segment: ja,
      minSimilarity: MIN_SIMILARITY,
      final: true,
      timeoutMs: await msUntilFilePosition(page, ja.endSec + STANDARD_ROW_SEC),
    });
    expect(mostlyEnglish(toEnglish.translation), `ja->en translation is English (${describeScript(toEnglish.translation)})`).toBe(true);
    await expectEngineBadge(page, 'standard');
  } finally {
    await logTimeline(page, label, tapAt, audio).catch(() => undefined);
  }
  await tapStopAndExpectIdle(page);
});

test('AT-7.8b History keeps a Standard conversation across a reload', async ({ launch }) => {
  test.setTimeout(120_000);
  const label = 'AT-7.8b';
  const audio = buildMicAudio('standard-history', [{ silence: STANDARD_LEAD_SEC }, { fixture: 'en-polite' }, { silence: 6 }]);
  const en = placed(audio, 'en-polite');
  const { page } = await launch({ mic: audio, settings: { engine: 'standard', speechOutput: false } });
  await openApp(page);
  await watchConversation(page);
  const tapAt = await startAndExpectReady(page, audio, label, 15_000);
  try {
    await waitForDirection(page, {
      source: 'en',
      target: 'ja',
      segment: en,
      minSimilarity: MIN_SIMILARITY,
      final: true,
      timeoutMs: await msUntilFilePosition(page, en.endSec + STANDARD_ROW_SEC),
    });
  } finally {
    await logTimeline(page, label, tapAt, audio).catch(() => undefined);
  }
  await tapStopAndExpectIdle(page);
  const rows = await readRows(page);

  await goToTab(page, 'history');
  await expect(page.getByTestId(TID.historyItem), 'the conversation is listed').toHaveCount(1);
  await page.reload();
  if (!(await screen(page, 'history').isVisible())) await goToTab(page, 'history');
  await expect(page.getByTestId(TID.historyItem), 'the conversation survived the reload').toHaveCount(1);
  await page.getByTestId(TID.historyItem).click();
  const detail = page.getByTestId(TID.historyDetail);
  for (const row of rows) {
    await expect(detail, 'the saved row shows what was said').toContainText(row.original);
    await expect(detail, 'the saved row shows the translation').toContainText(row.translation);
  }
});
