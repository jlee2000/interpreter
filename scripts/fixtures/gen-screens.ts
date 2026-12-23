// Renders the chat-screenshot fixtures for AT-2 with Playwright and writes
// tests/fixtures/screens/*.png plus tests/fixtures/screens/manifest.json.
//
// Run: npx tsx scripts/fixtures/gen-screens.ts
//
// Fails (exit 1) if any bubble is clipped, overflows, sits on the wrong side,
// or renders text that differs from the recorded message.

import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import type { ScreenFixture, ScreenManifest } from '../../tests/lib/types';
import { SCREENS } from './screens/conversations';
import { deriveFeatures, messagesOf } from './screens/features';
import { checkLayout, checkSpec, HEIGHT, measure, SCALE, WIDTH } from './screens/layout';
import { renderScreen } from './screens/template';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const OUT_DIR = join(ROOT, 'tests/fixtures/screens');

async function main(): Promise<void> {
  const ids = new Set<string>();
  for (const spec of SCREENS) {
    if (ids.has(spec.id)) throw new Error(`duplicate fixture id ${spec.id}`);
    ids.add(spec.id);
  }
  const specErrors = SCREENS.flatMap(checkSpec);
  if (specErrors.length > 0) throw new Error(`invalid fixture data:\n${specErrors.join('\n')}`);

  mkdirSync(OUT_DIR, { recursive: true });
  for (const name of readdirSync(OUT_DIR)) {
    if (name.endsWith('.png')) rmSync(join(OUT_DIR, name));
  }

  const playwrightVersion = (
    JSON.parse(readFileSync(join(ROOT, 'node_modules/@playwright/test/package.json'), 'utf8')) as {
      version: string;
    }
  ).version;

  const browser = await chromium.launch();
  const fixtures: ScreenFixture[] = [];
  const layoutErrors: string[] = [];
  try {
    for (const spec of SCREENS) {
      const context = await browser.newContext({
        viewport: { width: WIDTH, height: HEIGHT },
        deviceScaleFactor: SCALE,
        colorScheme: spec.theme,
        locale: 'ja-JP',
      });
      const page = await context.newPage();
      await page.setContent(renderScreen(spec), { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      const errors = checkLayout(spec, await measure(page));
      layoutErrors.push(...errors);

      const file = `${spec.id}.png`;
      await page.screenshot({ path: join(OUT_DIR, file), type: 'png', scale: 'device', animations: 'disabled' });
      await context.close();

      fixtures.push({
        id: spec.id,
        file,
        theme: spec.theme,
        width: WIDTH,
        height: HEIGHT,
        deviceScaleFactor: SCALE,
        features: deriveFeatures(spec),
        messages: messagesOf(spec).map(({ side, text, referenceEnglish }) => ({ side, text, referenceEnglish })),
      });
      console.log(`${errors.length ? 'FAIL' : 'ok  '} ${file} (${spec.theme}, ${fixtures.at(-1)?.messages.length} messages)`);
    }
    if (layoutErrors.length > 0) {
      // No manifest for a bad render, so tests cannot pass on clipped screenshots.
      rmSync(join(OUT_DIR, 'manifest.json'), { force: true });
      console.error(`\nLayout check failed:\n${layoutErrors.join('\n')}`);
      process.exitCode = 1;
      return;
    }
    const manifest: ScreenManifest = {
      generatedWith: `scripts/fixtures/gen-screens.ts, Playwright ${playwrightVersion}, Chromium ${browser.version()}`,
      fixtures,
    };
    writeFileSync(join(OUT_DIR, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  } finally {
    await browser.close();
  }

  const light = fixtures.filter((f) => f.theme === 'light').length;
  console.log(`\nWrote ${fixtures.length} screenshots (${light} light, ${fixtures.length - light} dark) and manifest.json`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
