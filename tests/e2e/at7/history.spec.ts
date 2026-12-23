import { TID } from '../../../src/core/testids';
import { goToTab, openApp, screen } from '../lib/app';
import { expect, test } from '../lib/fixtures';
import { log } from '../lib/secrets';
import { readMessages, readText } from '../lib/text-screen';

/**
 * AT-7 flow 8: history survives a reload. One Read call makes a session; after a reload History
 * lists it, opening it shows the entries, Export Markdown holds the original and the translation,
 * and Delete removes it. (A conversation kept in History is checked in conversation.spec.ts.)
 */

const SHORT_THREAD = '相手: 明日の映画って何時からだっけ？\n自分: 19時からだよ。駅で待ち合わせしよう';

test('AT-7.8 History survives a reload: listed, opened, exported as Markdown, deleted', async ({ launch }) => {
  const { page } = await launch();
  await openApp(page, 'text');
  await readText(page, SHORT_THREAD, 'Read for history');
  const messages = await readMessages(page);
  expect(messages.length, 'the Read result has messages').toBeGreaterThan(0);

  // The session is saved before the reload (writes are queued, so wait for the list).
  await goToTab(page, 'history');
  await expect(page.getByTestId(TID.historyItem), 'the session is listed before the reload').toHaveCount(1);

  await page.reload();
  if (!(await screen(page, 'history').isVisible())) await goToTab(page, 'history');
  await expect(page.getByTestId(TID.historyList), 'History lists sessions after the reload').toBeVisible();
  await expect(page.getByTestId(TID.historyItem), 'the session survived the reload').toHaveCount(1);

  await page.getByTestId(TID.historyItem).click();
  const detail = page.getByTestId(TID.historyDetail);
  await expect(detail).toBeVisible();
  for (const message of messages) {
    await expect(detail, 'the saved entry shows the original').toContainText(message.original);
    await expect(detail, 'the saved entry shows the translation').toContainText(message.english);
  }

  await page.getByTestId(TID.historyExport).click();
  await expect(page.getByTestId(TID.historyExport)).toHaveAttribute('data-exported', 'true');
  const markdown = await page.getByTestId(TID.historyExportText).inputValue();
  for (const message of messages) {
    expect(markdown, 'the Markdown holds the original').toContain(message.original);
    expect(markdown, 'the Markdown holds the translation').toContain(message.english);
  }

  await page.getByTestId(TID.historyDelete).click();
  await page.getByTestId(TID.confirmYes).click();
  await expect(page.getByTestId(TID.historyEmpty), 'the list is empty after Delete').toBeVisible();
  await expect(page.getByTestId(TID.historyItem)).toHaveCount(0);

  await page.reload();
  if (!(await screen(page, 'history').isVisible())) await goToTab(page, 'history');
  await expect(page.getByTestId(TID.historyEmpty), 'still empty after another reload').toBeVisible();
  log(`AT-7.8: ${messages.length} messages saved, exported (${markdown.length} chars of Markdown) and deleted`);
});
