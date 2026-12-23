// The PWA pieces of the built app, in the same WebKit setup as AT-8: manifest, icons, iOS meta
// tags, and the service worker (reachable, carrying the build id, registering and taking control).

import { TID } from '../../../src/core/testids';
import { expect, test, tid } from './helpers';

test.use({ serviceWorkers: 'allow' });

function pngSize(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(1, 4).toString('ascii')).toBe('PNG');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

test('manifest and icons are reachable under the base path and well formed', async ({ request, baseURL }) => {
  const manifestUrl = new URL('manifest.webmanifest', baseURL).href;
  const response = await request.get(manifestUrl);
  expect(response.status()).toBe(200);
  const manifest = (await response.json()) as {
    name: string;
    short_name: string;
    display: string;
    start_url: string;
    scope: string;
    background_color: string;
    theme_color: string;
    icons: { src: string; sizes: string; type: string; purpose?: string }[];
  };
  expect(manifest).toMatchObject({ name: 'Interpreter', short_name: 'Interpreter', display: 'standalone' });
  // Relative to the manifest, so both resolve to the base path exactly once.
  expect(new URL(manifest.start_url, manifestUrl).pathname).toBe('/interpreter/');
  expect(new URL(manifest.scope, manifestUrl).pathname).toBe('/interpreter/');
  expect(manifest.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  expect(manifest.icons.map((icon) => `${icon.sizes} ${icon.purpose ?? 'any'}`).sort()).toEqual([
    '192x192 any',
    '512x512 any',
    '512x512 maskable',
  ]);
  for (const icon of manifest.icons) {
    const image = await request.get(new URL(icon.src, manifestUrl).href);
    expect(image.status(), icon.src).toBe(200);
    const [width] = icon.sizes.split('x').map(Number);
    expect(pngSize(await image.body())).toEqual({ width, height: width });
  }
});

test('index.html carries the iOS and PWA tags, and every linked asset answers', async ({ request }) => {
  const response = await request.get('./');
  const html = await response.text();
  for (const pattern of [
    /<html lang="en">/,
    /name="viewport"[^>]+viewport-fit=cover/,
    /name="theme-color"[^>]+media="\(prefers-color-scheme: light\)"/,
    /name="theme-color"[^>]+media="\(prefers-color-scheme: dark\)"/,
    /name="apple-mobile-web-app-capable" content="yes"/,
    /name="mobile-web-app-capable" content="yes"/,
    /name="apple-mobile-web-app-status-bar-style"/,
    /name="apple-mobile-web-app-title" content="Interpreter"/,
    /name="description"/,
    /rel="manifest" href="\/interpreter\/manifest\.webmanifest"/,
  ]) {
    expect(html).toMatch(pattern);
  }
  const hrefs = [...html.matchAll(/<link[^>]+href="([^"]+)"/g)].map((match) => match[1] ?? '');
  expect(hrefs.length).toBeGreaterThanOrEqual(5);
  for (const href of hrefs) {
    expect(href.startsWith('/interpreter/'), href).toBe(true);
    expect((await request.get(new URL(href, response.url()).href)).status(), href).toBe(200);
  }
  const touch = await request.get(new URL('icons/apple-touch-icon.png', response.url()).href);
  expect(pngSize(await touch.body())).toEqual({ width: 180, height: 180 });
});

test('the service worker carries the app build id, registers, and controls the page after a reload', async ({
  page,
  request,
}) => {
  const worker = await request.get('sw.js');
  expect(worker.status()).toBe(200);
  const source = await worker.text();
  const buildId = /var BUILD_ID = "([^"]+)"/.exec(source)?.[1] ?? '';
  expect(buildId).toMatch(/^\d{8}T\d{6}Z-[0-9a-f]{7}$/);

  const html = await (await request.get('./')).text();
  const script = /<script[^>]+src="([^"]+\.js)"/.exec(html)?.[1] ?? '';
  const bundle = await (await request.get(new URL(script, worker.url()).href)).text();
  for (const id of new Set(bundle.match(/\d{8}T\d{6}Z-[0-9a-f]{7}/g) ?? [])) expect(id).toBe(buildId);

  await page.goto('./?demo=1');
  await expect(tid(page, TID.navConversation)).toBeVisible();
  const scope = await page.evaluate(async () => {
    if (!('serviceWorker' in navigator)) return 'unsupported';
    const registration = await navigator.serviceWorker.ready;
    return registration.scope;
  });
  test.skip(scope === 'unsupported', 'This WebKit build has no service worker support');
  expect(new URL(scope).pathname).toBe('/interpreter/');

  await page.reload();
  await expect(tid(page, TID.navConversation)).toBeVisible();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null)).toMatch(
    /\/interpreter\/sw\.js$/,
  );
  const caches = await page.evaluate(() => window.caches.keys());
  expect(caches).toContain(`interpreter-shell-${buildId}`);
  // A first install is not an update: no "new version" notice.
  await expect(page.getByText('A new version is ready.')).toHaveCount(0);
});
