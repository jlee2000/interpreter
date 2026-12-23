import { expect, type Page } from '@playwright/test';
import { TID } from '../../../src/core/testids';
import { enterSecret } from './secrets';

/** Wait for a key test to finish, pressing Test if saving did not start one. Returns `ok` or `error`. */
export async function waitForKeyResult(page: Page): Promise<string> {
  const status = page.getByTestId(TID.keyStatus);
  await expect(status).toHaveAttribute('data-state', /^(testing|ok|error|saved)$/);
  if ((await status.getAttribute('data-state')) === 'saved') await page.getByTestId(TID.keyTest).click();
  await expect(status, 'the key test finishes').toHaveAttribute('data-state', /^(ok|error)$/, { timeout: 45_000 });
  return (await status.getAttribute('data-state')) ?? '';
}

/** Enter a key in Settings (without `fill`, see secrets.ts), save it, and wait for its test. */
export async function saveKey(page: Page, key: string): Promise<string> {
  const input = page.getByTestId(TID.keyInput);
  await expect(input).toHaveAttribute('type', 'password');
  await enterSecret(input, key);
  await page.getByTestId(TID.keySave).click();
  return waitForKeyResult(page);
}
