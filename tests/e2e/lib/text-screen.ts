import { expect, type Locator, type Page } from '@playwright/test';
import type { Speaker } from '../../../src/contracts';
import { TID } from '../../../src/core/testids';

/** Helpers for the Text screen (Read and Reply), through its test IDs only. */

export const textScreen = (page: Page) => page.getByTestId(TID.screenText);
export const textError = (page: Page) => textScreen(page).getByTestId(TID.textError);

/**
 * Wait until `success` shows, or fail at once with the error banner's kind and message if the
 * request failed instead. Never waits on a spinner.
 */
export async function waitForTextOutcome(page: Page, success: Locator, label: string, timeoutMs = 90_000): Promise<void> {
  const error = textError(page);
  try {
    await success.or(error).first().waitFor({ state: 'visible', timeout: timeoutMs });
  } catch (cause) {
    throw new Error(`${label}: neither a result nor an error appeared within ${Math.round(timeoutMs / 1000)} s`, { cause });
  }
  if (await error.isVisible()) {
    const kind = await error.getAttribute('data-kind');
    const message = ((await error.textContent()) ?? '').trim();
    throw new Error(`${label} failed: the error banner shows data-kind="${kind}": "${message}"`);
  }
  await expect(success).toBeVisible();
}

export interface ReadMessageView {
  speaker: Speaker | string;
  original: string;
  english: string;
}

/** The messages of the Read result, in order. */
export async function readMessages(page: Page): Promise<ReadMessageView[]> {
  const messages = textScreen(page).getByTestId(TID.readResult).getByTestId(TID.readMessage);
  const count = await messages.count();
  const out: ReadMessageView[] = [];
  for (let index = 0; index < count; index += 1) {
    const message = messages.nth(index);
    out.push({
      speaker: (await message.getAttribute('data-speaker')) ?? '',
      original: ((await message.getByTestId(TID.readMessageOriginal).textContent()) ?? '').trim(),
      english: ((await message.getByTestId(TID.readMessageEnglish).textContent()) ?? '').trim(),
    });
  }
  return out;
}

/** Read the given text on the Read tab and wait for the result. */
export async function readText(page: Page, text: string, label: string): Promise<void> {
  const screen = textScreen(page);
  await expect(screen.getByTestId(TID.textTabRead)).toHaveAttribute('aria-pressed', 'true');
  await screen.getByTestId(TID.readInput).fill(text);
  await screen.getByTestId(TID.readSubmit).click();
  await waitForTextOutcome(page, screen.getByTestId(TID.readResult), label);
  await expect(screen.getByTestId(TID.readBusy), 'no spinner once the result is shown').toHaveCount(0);
}
