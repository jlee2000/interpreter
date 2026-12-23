import { GeminiError } from '../contracts';

/**
 * Hand validation of structured responses. Every helper throws `GeminiError('bad-response')`
 * naming the field that did not fit, so a malformed answer never reaches a screen.
 */

function bad(message: string): GeminiError {
  return new GeminiError('bad-response', `The response did not match the expected shape: ${message}.`);
}

/** Parse the JSON text of a structured response. Tolerates a Markdown code fence around it. */
export function parseJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  try {
    return JSON.parse(fenced?.[1] ?? trimmed);
  } catch {
    throw bad(`not JSON (${trimmed.slice(0, 80)})`);
  }
}

export function asObject(value: unknown, path: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad(`${path} is not an object`);
  return value as Record<string, unknown>;
}

export function asArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) throw bad(`${path} is not an array`);
  return value;
}

/** A required string, trimmed. */
export function asString(value: unknown, path: string): string {
  if (typeof value !== 'string') throw bad(`${path} is not a string`);
  return value.trim();
}

/** A string that may be null, missing or empty: all three become `undefined`. */
export function asOptionalString(value: unknown, path: string): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') throw bad(`${path} is not a string or null`);
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function asEnum<T extends string>(value: unknown, allowed: readonly T[], path: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw bad(`${path} is not one of ${allowed.join(', ')}`);
  }
  return value as T;
}

export function badResponse(message: string): GeminiError {
  return bad(message);
}
