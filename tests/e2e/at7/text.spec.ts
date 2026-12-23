import { resolve } from 'node:path';
import { TID } from '../../../src/core/testids';
import { FIXTURES, loadJson, loadScreenManifest, similarity } from '../../lib/at';
import type { PastedThreadFixture } from '../../lib/types';
import { openApp } from '../lib/app';
import { expect, test } from '../lib/fixtures';
import { log } from '../lib/secrets';
import { describeScript, looksEnglish, looksJapanese, mostlyEnglish } from '../lib/text';
import { readMessages, readText, textScreen, waitForTextOutcome } from '../lib/text-screen';

/**
 * AT-7 flows 4, 5 and 6: Read from text, Read from a screenshot, Reply with copy.
 * One Read call, one screenshot call, and a reply plus its back-translation: four API calls.
 */

test('AT-7.4 Read from text: the labelled thread comes back as a gist and every message, in order, with speakers', async ({
  launch,
}) => {
  const thread = loadJson<PastedThreadFixture[]>('tests/fixtures/text/pasted-thread.json').find(
    (item) => item.id === 'thread-labelled-dinner',
  );
  if (!thread) throw new Error('fixture thread-labelled-dinner is missing');
  const { page } = await launch();
  await openApp(page, 'text');

  await readText(page, thread.pasted, 'Read from text');

  const gist = ((await textScreen(page).getByTestId(TID.readGist).textContent()) ?? '').trim();
  expect(gist.length, 'the gist is not empty').toBeGreaterThan(0);
  expect(mostlyEnglish(gist), `the gist is in English (${describeScript(gist)}): "${gist}"`).toBe(true);

  const messages = await readMessages(page);
  expect(messages.length, 'one message per line of the pasted thread').toBe(thread.messages.length);
  expect(
    messages.map((message) => message.speaker),
    'speakers in order',
  ).toEqual(thread.messages.map((message) => message.speaker));
  thread.messages.forEach((expected, index) => {
    const actual = messages[index];
    const score = similarity(actual?.original ?? '', expected.text);
    expect(score, `message ${index + 1} original "${actual?.original}" matches "${expected.text}"`).toBeGreaterThanOrEqual(0.85);
    expect(mostlyEnglish(actual?.english ?? ''), `message ${index + 1} English "${actual?.english}"`).toBe(true);
  });
  log(`AT-7.4: ${messages.length} messages, gist ${gist.length} chars`);
});

test('AT-7.5 Read from a screenshot: the messages come back in order, on the right side, all of them', async ({ launch }) => {
  const shot = loadScreenManifest().fixtures.find((item) => item.id === 'light-07-restaurant-booking');
  if (!shot) throw new Error('screenshot fixture light-07-restaurant-booking is missing');
  const { page } = await launch();
  await openApp(page, 'text');
  const screen = textScreen(page);

  await screen.getByTestId(TID.readFile).setInputFiles(resolve(FIXTURES, 'screens', shot.file));
  await expect(screen.getByTestId(TID.readImage), 'the screenshot is added').toHaveCount(1);
  await expect(screen.getByTestId(TID.readSubmit)).toBeEnabled();
  await screen.getByTestId(TID.readSubmit).click();
  await waitForTextOutcome(page, screen.getByTestId(TID.readResult), 'Read from a screenshot');

  const messages = await readMessages(page);
  expect(messages.length, 'every bubble is found').toBe(shot.messages.length);
  expect(
    messages.map((message) => message.speaker),
    'left bubbles are them, right bubbles are me, in order',
  ).toEqual(shot.messages.map((message) => message.side));
  shot.messages.forEach((expected, index) => {
    const actual = messages[index]?.original ?? '';
    expect(similarity(actual, expected.text), `bubble ${index + 1} "${actual}" reads as "${expected.text}"`).toBeGreaterThanOrEqual(0.7);
  });
  log(`AT-7.5: ${messages.length} bubbles from ${shot.file}`);
});

/**
 * A sentence that ends in a です/ます form, optionally followed by a sentence-final particle.
 * Checked on sentence endings only, after trailing punctuation, symbols and emoji are removed.
 */
const POLITE_ENDING = /(です|でした|でしょう|ます|ました|ません|ませんか|ましょう|ございます)(よね|よ|ね|か|かね|わ|な)?$/u;
const TRAILING = /[\p{P}\p{S}\p{Z}\p{M}\p{Extended_Pictographic}\sー]+$/u; // ー: a drawn-out ending, ですー

function politeEndings(text: string): string[] {
  return text
    .split(/[。．.！!？?\n]+/u)
    .map((sentence) => sentence.replace(TRAILING, '').trim())
    .filter((sentence) => POLITE_ENDING.test(sentence));
}

// Register quality is graded properly, by a judge with a rubric, in AT-3. AT-7.6 makes one exact
// check that the chosen register reached the reply: Casual means no sentence ends in です/ます.
// The back-translation's independence (it sees only the Japanese) is also checked in AT-3.
test('AT-7.6 Reply with copy: a casual Japanese reply with no です/ます endings, an English back-translation, and Copy', async ({
  launch,
}) => {
  const { page } = await launch();
  await openApp(page, 'text');
  const screen = textScreen(page);
  await screen.getByTestId(TID.textTabReply).click();
  await expect(screen.getByTestId(TID.textTabReply)).toHaveAttribute('aria-pressed', 'true');

  await screen.getByTestId(TID.replyInput).fill("Thanks for dinner last night, it was a lot of fun. Let's do it again soon!");
  await screen.getByTestId(TID.replyRegisterCasual).click();
  await expect(screen.getByTestId(TID.replyRegisterCasual), 'casual is chosen').toHaveAttribute('aria-pressed', 'true');
  await expect(screen.getByTestId(TID.replyRegisterPolite)).toHaveAttribute('aria-pressed', 'false');
  await expect(screen.getByTestId(TID.replyRegisterFormal)).toHaveAttribute('aria-pressed', 'false');

  await screen.getByTestId(TID.replySubmit).click();
  await waitForTextOutcome(page, screen.getByTestId(TID.replyResult), 'Reply');

  const replyText = screen.getByTestId(TID.replyText);
  const reply = (await replyText.textContent()) ?? '';
  expect(looksJapanese(reply), `the reply is in Japanese script (${describeScript(reply)}): "${reply}"`).toBe(true);
  expect(politeEndings(reply), `the casual reply ends no sentence in a です/ます form: "${reply}"`).toEqual([]);

  const back = screen.getByTestId(TID.replyBackTranslation);
  try {
    await back.waitFor({ state: 'visible', timeout: 60_000 });
  } catch (cause) {
    const busy = await screen.getByTestId(TID.replyBackBusy).count();
    throw new Error(`No back-translation within 60 s (still loading: ${busy > 0}; a failed back-translation has no test ID)`, {
      cause,
    });
  }
  const backText = ((await back.textContent()) ?? '').trim();
  expect(backText.length, 'the back-translation is not empty').toBeGreaterThan(0);
  expect(looksEnglish(backText), `the back-translation is English (${describeScript(backText)}): "${backText}"`).toBe(true);

  await page.bringToFront();
  await screen.getByTestId(TID.replyCopy).click();
  await expect(screen.getByTestId(TID.replyCopy), 'Copy confirms').toHaveAttribute('data-copied', 'true');
  const clipboard = await page.evaluate(() => navigator.clipboard.readText());
  expect(clipboard, 'the clipboard holds exactly the reply').toBe(reply);
  log(`AT-7.6: reply ${Array.from(reply).length} chars, back-translation ${backText.length} chars`);
});
