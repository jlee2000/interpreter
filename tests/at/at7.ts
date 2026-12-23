import type { AtContext } from '../lib/at';
import { getApiKey } from '../lib/env';
import { NoKeyError } from '../lib/nodeGemini';
import { runPlaywrightProject } from '../lib/playwrightRun';
import type { AtResult } from '../lib/types';

/**
 * AT-7: end to end in Chromium with a fake microphone fed from WAV files and real Gemini calls.
 * The specs live in tests/e2e/at7/. Nine flows are required by the work order:
 * Two-way on each engine (2), Listen, Read from text, Read from a screenshot, Reply with copy,
 * key entry and bad-key error, history surviving a reload, and a clear offline state.
 */
export async function run(ctx: AtContext): Promise<AtResult> {
  if (!getApiKey()) throw new NoKeyError();
  return runPlaywrightProject(ctx, {
    id: 'AT-7',
    title: 'End to end in Chromium with a fake microphone',
    project: 'at7',
    minTests: 9,
    timeoutMs: 40 * 60_000,
  });
}
