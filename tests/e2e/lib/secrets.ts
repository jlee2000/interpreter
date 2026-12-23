import type { Locator } from '@playwright/test';
import { getApiKey, scrub } from '../../lib/env';

/**
 * The real key, and everything that keeps it out of the report.
 *
 * - The key is loaded in Node from .env and reaches the browser only as data: a `storageState`
 *   entry or an `evaluate` argument. Neither appears in step titles; `locator.fill()` would
 *   (`Fill "<value>"`), so the key is never filled.
 * - No assertion ever takes the key, or an element showing the masked key, as its subject:
 *   a failing matcher prints what it received. Checks about the key run inside the page and
 *   return booleans or lengths.
 * - On failure Playwright writes an ARIA snapshot of the page into error-context.md. The masked
 *   key on the Settings screen begins with the key's own first characters, so page snapshots
 *   are switched off for every worker that loads this module.
 * - Anything printed goes through `scrub`, which removes the key and anything shaped like one.
 */

process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

export function requireApiKey(): string {
  const key = getApiKey();
  if (!key) {
    throw new Error('GEMINI_API_KEY is missing from .env: the end-to-end tests call the real Gemini API and need it.');
  }
  return key;
}

/** A progress line for the report. Scrubbed. */
export function log(message: string): void {
  process.stdout.write(`  [e2e] ${scrub(message)}\n`);
}

/**
 * Put a secret into a React-controlled input without `fill()`: set the value through the native
 * setter and fire `input`, as typing would.
 */
export async function enterSecret(input: Locator, secret: string): Promise<void> {
  await input.evaluate((element, value) => {
    const field = element as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    field.focus();
    if (setter) setter.call(field, value);
    else field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }, secret);
}

/** Facts about how the page shows a secret, checked in the page so the secret is never printed. */
export interface SecretDisplay {
  visible: boolean;
  textLength: number;
  containsSecret: boolean;
  /** Longest run of the secret's characters (in order, from its start) that the text contains. */
  longestPrefix: number;
}

export async function describeSecretDisplay(element: Locator, secret: string): Promise<SecretDisplay> {
  return element.evaluate((node, value) => {
    const text = node.textContent ?? '';
    let longestPrefix = 0;
    for (let length = 1; length <= value.length; length += 1) {
      if (text.includes(value.slice(0, length))) longestPrefix = length;
      else break;
    }
    const visible = typeof node.checkVisibility === 'function' ? node.checkVisibility() : true;
    return { visible, textLength: text.length, containsSecret: text.includes(value), longestPrefix };
  }, secret);
}

/** True when the page's DOM text or any input value contains the secret. */
export async function pageShowsSecret(input: Locator, secret: string): Promise<boolean> {
  return input.evaluate((node, value) => {
    const doc = node.ownerDocument;
    if ((doc.body.textContent ?? '').includes(value)) return true;
    const fields = [...Array.from(doc.getElementsByTagName('input')), ...Array.from(doc.getElementsByTagName('textarea'))];
    for (const field of fields) {
      if (field.value.includes(value)) return true;
    }
    return doc.documentElement.outerHTML.includes(value);
  }, secret);
}
