import { TID } from '../../../src/core/testids';
import { scrub } from '../../lib/env';
import { goToTab, openApp, screen } from '../lib/app';
import { buildMicAudio, placed, STANDARD_LEAD_SEC } from '../lib/audio';
import {
  expectEngineBadge,
  expectListening,
  msUntilFilePosition,
  tapStart,
  tapStopAndExpectIdle,
  waitForDirection,
} from '../lib/conversation';
import { expect, test } from '../lib/fixtures';
import { log, requireApiKey } from '../lib/secrets';
import { saveKey } from '../lib/settings-screen';
import { readMessages, readText } from '../lib/text-screen';

/**
 * AT-10 smoke subset of AT-7 against the deployed site (`baseURL` is the live URL). Run with
 * `PW_DEPLOYED_ONLY=1 npx playwright test --project=at10`, or `npm run verify:deployed`, which
 * also probes the manifest, service worker and icons over HTTP. Three API calls: the key test,
 * one Read and one Standard utterance.
 */

/** The build id from vite.config.ts: a UTC stamp and the commit's short hash. */
const BUILD_ID = /^\d{8}T\d{6}Z-[0-9a-f]{7}$/;

test('AT-10.1 The app shell loads over HTTPS with no console errors, and the service worker controls it after a reload', async ({
  launch,
}) => {
  const { page, baseURL } = await launch({ key: 'none' });
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(scrub(message.text()));
  });
  page.on('pageerror', (error) => errors.push(scrub(error.message)));

  const response = await page.goto('./');
  expect(response?.status(), 'the page answers 200').toBe(200);
  expect(new URL(page.url()).protocol, 'served over HTTPS').toBe('https:');
  await expect(screen(page, 'conversation'), 'the app shell renders').toBeVisible();

  const worker = await page.evaluate(async () => {
    const ready = await Promise.race([
      navigator.serviceWorker.ready.then((registration) => ({ scope: registration.scope, active: registration.active !== null })),
      new Promise<null>((done) => setTimeout(() => done(null), 20_000)),
    ]);
    return ready;
  });
  expect(worker, 'a service worker registers and activates within 20 s').not.toBeNull();
  expect(worker?.scope, 'the worker is scoped to the app').toBe(new URL(baseURL).href);

  await page.reload();
  await expect(screen(page, 'conversation')).toBeVisible();
  const controlled = await page.evaluate(() => navigator.serviceWorker.controller !== null);
  expect(controlled, 'the service worker controls the page after a reload').toBe(true);

  await goToTab(page, 'settings');
  const build = ((await page.getByTestId(TID.appVersion).textContent()) ?? '').trim();
  expect(build, 'a real build id, not the dev placeholder').not.toBe('dev');
  expect(build, 'the build id has the stamp-and-commit form').toMatch(BUILD_ID);
  expect(errors, 'no console errors while loading, reloading and opening Settings').toEqual([]);
  log(`AT-10.1: build ${build}, worker scope ${worker?.scope}`);
});

test('AT-10.2 The key can be entered and tested OK, then Read from text returns a result', async ({ launch }) => {
  const key = requireApiKey();
  const { page } = await launch({ key: 'none' });
  await openApp(page, 'settings');
  expect(await saveKey(page, key), 'the real key passes the test on the deployed site').toBe('ok');

  await goToTab(page, 'text');
  await readText(page, '相手: 今日はありがとう！また今度ごはん行こうね', 'Read on the deployed site');
  const messages = await readMessages(page);
  expect(messages.length, 'the Read result has messages').toBeGreaterThan(0);
  expect(messages[0]?.english.length ?? 0, 'with an English translation').toBeGreaterThan(0);
});

test('AT-10.3 One conversation on the Standard engine with the fake microphone produces a row', async ({ launch }) => {
  test.setTimeout(120_000);
  const audio = buildMicAudio('deployed-standard', [{ silence: STANDARD_LEAD_SEC }, { fixture: 'ja-question' }, { silence: 6 }]);
  const ja = placed(audio, 'ja-question');
  const { page } = await launch({ mic: audio, settings: { engine: 'standard', speechOutput: false } });
  await openApp(page);
  await expectEngineBadge(page, 'standard');
  await tapStart(page);
  await expectListening(page, 15_000);
  const row = await waitForDirection(page, {
    source: 'ja',
    target: 'en',
    segment: ja,
    minSimilarity: 0.6,
    final: true,
    timeoutMs: await msUntilFilePosition(page, ja.endSec + 30),
  });
  expect(row.translation.length, 'the row has a translation').toBeGreaterThan(0);
  await tapStopAndExpectIdle(page);
  log(`AT-10.3: ja->en similarity ${row.similarity.toFixed(2)}`);
});
