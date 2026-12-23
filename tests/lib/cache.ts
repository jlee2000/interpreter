import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT } from './env';

/** Git-ignored. Holds real API responses so reruns cost nothing. */
export const CACHE_ROOT = resolve(ROOT, 'tests', '.cache');

/** JSON with object keys sorted, so equal requests hash equally. */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (inner && typeof inner === 'object' && !Array.isArray(inner) && !(inner instanceof Uint8Array)) {
      const sorted: Record<string, unknown> = {};
      for (const key of Object.keys(inner as Record<string, unknown>).sort()) {
        sorted[key] = (inner as Record<string, unknown>)[key];
      }
      return sorted;
    }
    return inner;
  });
}

export function hashOf(value: unknown): string {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

export function hashBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** One JSON file per key under tests/.cache/<namespace>/. */
export class DiskCache<T> {
  private readonly dir: string;

  constructor(namespace: string) {
    this.dir = resolve(CACHE_ROOT, namespace);
    mkdirSync(this.dir, { recursive: true });
  }

  private file(key: string): string {
    return resolve(this.dir, `${key}.json`);
  }

  get(key: string): T | undefined {
    if (process.env.VERIFY_FRESH === '1') return undefined;
    const file = this.file(key);
    if (!existsSync(file)) return undefined;
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as T;
    } catch {
      return undefined;
    }
  }

  set(key: string, value: T): void {
    writeFileSync(this.file(key), JSON.stringify(value, null, 1));
  }
}
