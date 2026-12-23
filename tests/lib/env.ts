import { config } from 'dotenv';
import { resolve } from 'node:path';

/** Project root, wherever the script was started from. */
export const ROOT = resolve(import.meta.dirname, '..', '..');

config({ path: resolve(ROOT, '.env'), quiet: true });

/** The Gemini key from .env, or null. Never print the return value. */
export function getApiKey(): string | null {
  const key = process.env.GEMINI_API_KEY?.trim();
  return key ? key : null;
}

/** Remove the key from text before it is printed or written to a file. */
export function scrub(text: string): string {
  const key = getApiKey();
  let out = key ? text.split(key).join('[key]') : text;
  out = out.replace(/AIza[0-9A-Za-z_-]{35}/g, '[key]');
  return out;
}
