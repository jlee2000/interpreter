// Renders the app icons from one original SVG mark (two overlapping speech bubbles) with
// Playwright Chromium, and writes them to public/icons/. Run once and commit the output:
// the deploy build never needs a browser.
//
// Run: npx tsx scripts/gen-icons.ts
//
// Fails (exit 1) if a PNG has the wrong size, or if an icon that must be opaque has any
// transparent pixel.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from '@playwright/test';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const OUT_DIR = join(ROOT, 'public/icons');

// Light-theme tokens from src/styles/tokens.css: --accent, --accent-soft, --surface.
const ACCENT = '#0b6b62';
const ACCENT_SOFT = '#dcefec';
const SURFACE = '#ffffff';

/**
 * The mark on a 512 by 512 canvas, centred: a soft back bubble with its tail to the lower left,
 * and a white front bubble with its tail to the lower right, cut out from the back one by an
 * accent-coloured outline, with three dots. No text.
 */
function mark(scale: number): string {
  const back = `
    <rect x="80" y="88" width="240" height="176" rx="56" />
    <path d="M80 200 L96 318 L150 264 Z" />`;
  const front = `
    <rect x="176" y="192" width="240" height="176" rx="56" />
    <path d="M416 304 L400 422 L346 368 Z" />`;
  return `
  <g transform="translate(256 256) scale(${scale}) translate(-248 -254)">
    <g fill="${ACCENT_SOFT}">${back}</g>
    <g fill="${ACCENT}" stroke="${ACCENT}" stroke-width="28" stroke-linejoin="round">${front}</g>
    <g fill="${SURFACE}">${front}</g>
    <g fill="${ACCENT}">
      <circle cx="248" cy="280" r="17" />
      <circle cx="296" cy="280" r="17" />
      <circle cx="344" cy="280" r="17" />
    </g>
  </g>`;
}

interface IconSpec {
  file: string;
  size: number;
  /** `rounded`: rounded square with transparent corners. `full`: the whole square is filled (opaque). */
  background: 'rounded' | 'full';
  /** Scale of the mark. Maskable icons keep it inside the central safe circle (radius 40%). */
  scale: number;
}

const ICONS: IconSpec[] = [
  { file: 'icon-192.png', size: 192, background: 'rounded', scale: 1 },
  { file: 'icon-512.png', size: 512, background: 'rounded', scale: 1 },
  { file: 'icon-maskable-512.png', size: 512, background: 'full', scale: 0.78 },
  { file: 'apple-touch-icon.png', size: 180, background: 'full', scale: 0.92 },
];

function svg(spec: Pick<IconSpec, 'background' | 'scale'>, size?: number): string {
  const backdrop =
    spec.background === 'full'
      ? `<rect width="512" height="512" fill="${ACCENT}" />`
      : `<rect width="512" height="512" rx="112" fill="${ACCENT}" />`;
  const dimensions = size === undefined ? '' : ` width="${size}" height="${size}"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"${dimensions}>${backdrop}${mark(spec.scale)}</svg>`;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngSize(bytes: Buffer): { width: number; height: number } {
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('not a PNG');
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** The smallest alpha value in the image, read back through a canvas. */
async function minimumAlpha(page: Page, png: Buffer): Promise<number> {
  return page.evaluate(async (dataUrl) => {
    const image = new Image();
    image.src = dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('no 2d context');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let min = 255;
    for (let index = 3; index < data.length; index += 4) min = Math.min(min, data[index] ?? 0);
    return min;
  }, `data:image/png;base64,${png.toString('base64')}`);
}

async function main(): Promise<void> {
  mkdirSync(OUT_DIR, { recursive: true });
  const problems: string[] = [];

  writeFileSync(join(OUT_DIR, 'favicon.svg'), `${svg({ background: 'rounded', scale: 1 })}\n`);
  console.log('wrote public/icons/favicon.svg');

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ deviceScaleFactor: 1 });
    const page = await context.newPage();
    for (const spec of ICONS) {
      await page.setViewportSize({ width: spec.size, height: spec.size });
      await page.setContent(
        `<!doctype html><html><head><style>html,body{margin:0;padding:0;background:transparent}svg{display:block}</style></head><body>${svg(spec, spec.size)}</body></html>`,
      );
      const path = join(OUT_DIR, spec.file);
      await page.screenshot({
        path,
        type: 'png',
        omitBackground: spec.background !== 'full',
        clip: { x: 0, y: 0, width: spec.size, height: spec.size },
      });

      const bytes = readFileSync(path);
      const { width, height } = pngSize(bytes);
      const alpha = await minimumAlpha(page, bytes);
      if (width !== spec.size || height !== spec.size) {
        problems.push(`${spec.file}: ${width}x${height}, expected ${spec.size}x${spec.size}`);
      }
      if (spec.background === 'full' && alpha !== 255) {
        problems.push(`${spec.file}: has transparent pixels (minimum alpha ${alpha})`);
      }
      console.log(
        `wrote public/icons/${spec.file}: ${width}x${height}, ${bytes.length} bytes, ${alpha === 255 ? 'opaque' : `min alpha ${alpha}`}`,
      );
    }
  } finally {
    await browser.close();
  }

  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
