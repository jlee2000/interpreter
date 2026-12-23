import { config } from 'dotenv';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

/** Project root, wherever the script was started from. */
export const ROOT = resolve(import.meta.dirname, '..', '..');

config({ path: resolve(ROOT, '.env'), quiet: true });

/** The Gemini key from .env, or null. Never print the return value. */
export function getApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  return key ? key : null;
}

const HOME = homedir();

/**
 * Remove the key, and anything that identifies this machine or its user, from text
 * before it is printed or written to a file. Evidence files are committed to a public repository.
 */
export function scrub(text: string): string {
  const key = getApiKey();
  let out = key ? text.split(key).join('[key]') : text;
  out = out.replace(/AIza[0-9A-Za-z_-]{35}/g, '[key]');
  out = out.split(ROOT).join('<project>');
  if (HOME && HOME !== '/') out = out.split(HOME).join('~');
  return out;
}

/** Scrub a file that a tool wrote directly (test reporters write absolute paths). */
export function scrubFile(path: string): void {
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8');
  const clean = scrub(text);
  if (clean !== text) writeFileSync(path, clean);
}
