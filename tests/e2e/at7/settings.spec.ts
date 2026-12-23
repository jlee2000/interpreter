import { GEMINI_ERROR_TEXT } from '../../../src/core/messages';
import { TID } from '../../../src/core/testids';
import { API_KEY_STORAGE_KEY } from '../../../src/features/settings/stores';
import { openApp, screen } from '../lib/app';
import { expect, test } from '../lib/fixtures';
import { describeSecretDisplay, pageShowsSecret, requireApiKey } from '../lib/secrets';
import { saveKey, waitForKeyResult } from '../lib/settings-screen';

/**
 * AT-7 flow 7: key entry and the bad-key error. Two API calls: one test of an invented key,
 * which Gemini rejects, and one of the real key.
 *
 * The real key enters the page only through `enterSecret` (an evaluate argument). Nothing about
 * it is asserted with a matcher that could print it: the checks run in the page and return
 * booleans and lengths. Nor is the masked key ever a matcher's subject, because it begins with
 * the key's own first characters.
 */

/** Invented, and not shaped like a Google key, so no scan mistakes it for one. */
const BAD_KEY = 'e2e-invalid-key-0000000000000000000000';

test('AT-7.7 Key entry and bad-key error: no-key notice, a clear error for a bad key, OK for the real key, shown masked', async ({
  launch,
}) => {
  const key = requireApiKey();
  const { page } = await launch({ key: 'none' });
  await openApp(page, 'conversation');

  // No key: the Conversation screen says so, and its button goes to Settings.
  const conversation = screen(page, 'conversation');
  await expect(conversation.getByTestId(TID.noKeyNotice), 'the no-key notice on Conversation').toBeVisible();
  await conversation.getByTestId(TID.noKeyGoSettings).click();
  await expect(screen(page, 'settings'), 'the notice button opens Settings').toBeVisible();

  const input = page.getByTestId(TID.keyInput);
  const status = page.getByTestId(TID.keyStatus);
  await expect(input, 'the key input hides what is typed').toHaveAttribute('type', 'password');
  await expect(status).toHaveAttribute('data-state', 'none');

  // An invalid key: the error state, the bad-key kind, the documented wording.
  await input.fill(BAD_KEY);
  await page.getByTestId(TID.keySave).click();
  expect(await waitForKeyResult(page), 'an invalid key fails the test').toBe('error');
  await expect(status).toHaveAttribute('data-kind', 'bad-key');
  await expect(status).toContainText(GEMINI_ERROR_TEXT['bad-key']);

  // The real key: OK.
  expect(await saveKey(page, key), 'the real key passes the test').toBe('ok');
  await expect(status).not.toHaveAttribute('data-kind', /.+/);

  // Shown masked, never in full, and nowhere else on the page.
  const masked = await describeSecretDisplay(page.getByTestId(TID.keyMasked), key);
  expect(masked.visible, 'the masked key is shown').toBe(true);
  expect(masked.textLength, 'the masked key is not empty').toBeGreaterThan(0);
  expect(masked.containsSecret, 'the masked form does not contain the key').toBe(false);
  expect(masked.longestPrefix, 'the masked form shows at most the first few characters').toBeLessThanOrEqual(6);
  expect(await pageShowsSecret(input, key), 'the key is not in the page text, any input, or the markup').toBe(false);
  await expect(input, 'the key input is still a password field').toHaveAttribute('type', 'password');

  // Stored in this browser, and the Conversation screen no longer asks for it.
  const stored = await page.evaluate(({ name, value }) => localStorage.getItem(name) === value, {
    name: API_KEY_STORAGE_KEY,
    value: key,
  });
  expect(stored, 'the key is stored in localStorage').toBe(true);
  await page.getByTestId(TID.navConversation).click();
  await expect(conversation.getByTestId(TID.noKeyNotice), 'no notice once a key is stored').toHaveCount(0);
});
