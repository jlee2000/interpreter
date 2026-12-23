import { GEMINI_ERROR_TEXT } from '../../../src/core/messages';
import { TID } from '../../../src/core/testids';
import { STATUS_TEXT } from '../../../src/features/conversation/rows';
import { goToTab, openApp, screen } from '../lib/app';
import { startButton, statusText } from '../lib/conversation';
import { expect, test } from '../lib/fixtures';
import { probeState } from '../lib/page-probes';
import { textError, textScreen, waitForTextOutcome } from '../lib/text-screen';

/**
 * AT-7 flow 9: a clear offline state. Offline, the banner shows, Read and Start refuse at once
 * with the offline message (no spinner, no microphone); back online the banner goes and a Read
 * works again. One API call.
 */

const SHORT_TEXT = '相手: 了解、また明日ね！';

test('AT-7.9 A clear offline state: banner, offline errors instead of spinners, and recovery', async ({ launch }) => {
  const { page, context } = await launch();
  await openApp(page, 'text');
  const banner = page.getByTestId(TID.offlineBanner);
  await expect(banner, 'no banner while online').toHaveCount(0);

  await context.setOffline(true);
  await expect(banner, 'the offline banner shows').toBeVisible();

  // Read refuses with the offline message rather than spinning.
  const text = textScreen(page);
  await text.getByTestId(TID.readInput).fill(SHORT_TEXT);
  await text.getByTestId(TID.readSubmit).click();
  await expect(textError(page)).toBeVisible();
  await expect(textError(page)).toHaveAttribute('data-kind', 'offline');
  await expect(textError(page)).toContainText(GEMINI_ERROR_TEXT.offline);
  await expect(text.getByTestId(TID.readBusy), 'no spinner').toHaveCount(0);
  await expect(text.getByTestId(TID.readResult)).toHaveCount(0);

  // Start refuses with the offline message and never opens the microphone.
  await goToTab(page, 'conversation');
  await startButton(page).click();
  const error = screen(page, 'conversation').getByTestId(TID.convError);
  await expect(error, 'Start shows an error').toBeVisible();
  await expect(error, 'the error is a Gemini error (EngineErrorKind)').toHaveAttribute('data-kind', 'gemini');
  await expect(error, 'the specific kind is offline').toHaveAttribute('data-gemini-error', 'offline');
  await expect(startButton(page), 'the control stays idle').toHaveAttribute('aria-pressed', 'false');
  await expect(statusText(page)).toHaveText(STATUS_TEXT.idle);
  expect((await probeState(page)).captures, 'the microphone was not opened').toHaveLength(0);

  // Back online: the banner goes and a call works again.
  await context.setOffline(false);
  await expect(banner, 'the banner goes once online').toHaveCount(0);
  await goToTab(page, 'text');
  await text.getByTestId(TID.readSubmit).click();
  await waitForTextOutcome(page, text.getByTestId(TID.readResult), 'Read after coming back online');
  await expect(textError(page)).toHaveCount(0);
});
