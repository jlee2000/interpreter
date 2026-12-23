import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CACHE_ROOT } from './cache';

/**
 * A running log of every real API call the tests make, kept across runs in
 * tests/.cache/usage.jsonl (git-ignored). `summariseUsage` turns it into the
 * numbers for the report.
 */

const LOG = resolve(CACHE_ROOT, 'usage.jsonl');

export type UsageRecord =
  | {
      kind: 'generate';
      at: string;
      model: string;
      cached: boolean;
      /** True for an attempt that reached the API and failed (it still counts as a request). */
      failed?: boolean;
      inputTokens?: number;
      outputTokens?: number;
      /** The acceptance test or script that made the call. */
      source?: string;
    }
  | {
      kind: 'live';
      at: string;
      model: string;
      /** Number of Live sessions open at once. */
      sessions: number;
      /** Wall-clock seconds of streaming. */
      seconds: number;
      source?: string;
    };

export function recordUsage(record: UsageRecord): void {
  mkdirSync(CACHE_ROOT, { recursive: true });
  appendFileSync(LOG, `${JSON.stringify(record)}\n`);
}

export interface UsageSummary {
  generate: Record<string, { requests: number; cacheHits: number; inputTokens: number; outputTokens: number }>;
  totalRealRequests: number;
  live: Record<string, { runs: number; wallClockMinutes: number; sessionMinutes: number }>;
  totalLiveWallClockMinutes: number;
  totalLiveSessionMinutes: number;
}

export function summariseUsage(): UsageSummary {
  const summary: UsageSummary = {
    generate: {},
    totalRealRequests: 0,
    live: {},
    totalLiveWallClockMinutes: 0,
    totalLiveSessionMinutes: 0,
  };
  if (!existsSync(LOG)) return summary;
  for (const line of readFileSync(LOG, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let record: UsageRecord;
    try {
      record = JSON.parse(line) as UsageRecord;
    } catch {
      continue;
    }
    if (record.kind === 'generate') {
      const entry = (summary.generate[record.model] ??= { requests: 0, cacheHits: 0, inputTokens: 0, outputTokens: 0 });
      if (record.cached) {
        entry.cacheHits += 1;
      } else {
        entry.requests += 1;
        entry.inputTokens += record.inputTokens ?? 0;
        entry.outputTokens += record.outputTokens ?? 0;
        summary.totalRealRequests += 1;
      }
    } else {
      const entry = (summary.live[record.model] ??= { runs: 0, wallClockMinutes: 0, sessionMinutes: 0 });
      entry.runs += 1;
      entry.wallClockMinutes += record.seconds / 60;
      entry.sessionMinutes += (record.seconds * record.sessions) / 60;
      summary.totalLiveWallClockMinutes += record.seconds / 60;
      summary.totalLiveSessionMinutes += (record.seconds * record.sessions) / 60;
    }
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  for (const entry of Object.values(summary.live)) {
    entry.wallClockMinutes = round(entry.wallClockMinutes);
    entry.sessionMinutes = round(entry.sessionMinutes);
  }
  summary.totalLiveWallClockMinutes = round(summary.totalLiveWallClockMinutes);
  summary.totalLiveSessionMinutes = round(summary.totalLiveSessionMinutes);
  return summary;
}
