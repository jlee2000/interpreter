import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AtContext } from '../lib/at';
import { ROOT } from '../lib/env';
import { runPlaywrightProject } from '../lib/playwrightRun';
import type { AtResult } from '../lib/types';

/**
 * AT-8: layout in WebKit at 390 by 844 with capture and network mocked.
 * The spec lives in tests/e2e/at8/ and saves a screenshot of every screen, light and dark, to docs/screens/.
 */
export async function run(ctx: AtContext): Promise<AtResult> {
  const result = await runPlaywrightProject(ctx, {
    id: 'AT-8',
    title: 'Layout in WebKit at 390 by 844',
    project: 'at8',
    minTests: 20,
    timeoutMs: 30 * 60_000,
  });
  const screensDir = resolve(ROOT, 'docs', 'screens');
  const screenshots = existsSync(screensDir) ? readdirSync(screensDir).filter((name) => name.endsWith('.png')) : [];
  result.metrics.screenshots = screenshots.length;
  result.summary = `${result.summary} ${screenshots.length} screenshots in docs/screens/.`;
  result.evidence.push('docs/screens/');
  if (screenshots.length < 20 && result.status === 'PASS') {
    result.status = 'FAIL';
    result.failures.push({
      input: 'docs/screens/',
      expected: 'a screenshot of every screen in light and dark (at least 20 files)',
      actual: `${screenshots.length} files`,
    });
  }
  return result;
}
