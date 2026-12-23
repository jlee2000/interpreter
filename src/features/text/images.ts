import type { ImageInput } from '../../contracts';

/**
 * Screenshot preparation for Read: decode, downscale so the longer side is at most 2048 px,
 * export PNG when that stays under about 3 MB, otherwise JPEG at quality 0.9, and base64 it.
 * The arithmetic lives in pure functions; the canvas work sits behind `ImageEnv` so it can be faked.
 */

export const MAX_IMAGES = 6;
export const MAX_SIDE = 2048;
export const PNG_MAX_BYTES = 3 * 1024 * 1024;
export const JPEG_QUALITY = 0.9;
export const THUMB_SIDE = 240;
/**
 * The API accepts at most 20 MB per request, prompt included (docs/gemini-notes.md, section 5).
 * This is the budget for the base64 image data of one request, leaving room for the prompt.
 */
export const REQUEST_IMAGE_BUDGET = 19 * 1024 * 1024;

export const IMAGE_READ_MESSAGE = 'This image could not be read.';

export class ImageReadError extends Error {
  constructor(options?: { cause?: unknown }) {
    super(IMAGE_READ_MESSAGE, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'ImageReadError';
  }
}

export class ImagesTooLargeError extends Error {
  constructor() {
    super('These screenshots are too large to send together. Remove one or two and try again.');
    this.name = 'ImagesTooLargeError';
  }
}

export interface Size {
  width: number;
  height: number;
}

export type OutputType = 'image/png' | 'image/jpeg';

/**
 * The size to draw an image at so its longer side is at most `maxSide`. Never upscales.
 * The longer side lands exactly on `maxSide` when scaling; the shorter side is rounded and at least 1.
 */
export function fitWithin(size: Size, maxSide: number = MAX_SIDE): Size {
  const { width, height } = size;
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
    throw new RangeError('Image size must be positive');
  }
  if (!(maxSide >= 1)) throw new RangeError('maxSide must be at least 1');
  const longer = Math.max(width, height);
  if (longer <= maxSide) return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  const scale = maxSide / longer;
  if (width >= height) return { width: maxSide, height: Math.max(1, Math.round(height * scale)) };
  return { width: Math.max(1, Math.round(width * scale)), height: maxSide };
}

/** PNG when the PNG export is under the limit, otherwise JPEG. */
export function chooseFormat(pngBytes: number, limit: number = PNG_MAX_BYTES): OutputType {
  return pngBytes < limit ? 'image/png' : 'image/jpeg';
}

/** Base64 of a blob, without any `data:` prefix. */
export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  /** Free the decoded pixels or object URL. */
  release(): void;
}

/** The browser parts of preparation, replaceable in tests. */
export interface ImageEnv {
  decode(file: Blob): Promise<DecodedImage>;
  /** Draw `source` at `size` and encode it. */
  encode(source: CanvasImageSource, size: Size, type: OutputType, quality?: number): Promise<Blob>;
  /** A small JPEG data URL for the thumbnail list, or '' when it cannot be made. */
  thumbnail(source: CanvasImageSource, size: Size): string;
}

export interface PreparedImage {
  input: ImageInput;
  width: number;
  height: number;
  /** Data URL for the thumbnail, or ''. */
  thumbnail: string;
  /** Encoded size in bytes. */
  bytes: number;
}

export interface PrepareOptions {
  /** Skip the PNG attempt (used to shrink a request that is over budget). */
  jpegOnly?: boolean;
}

/** Decode, scale and encode one picked, pasted or dropped image. Rejects with `ImageReadError`. */
export async function prepareImage(
  file: Blob,
  options: PrepareOptions = {},
  env: ImageEnv = browserImageEnv,
): Promise<PreparedImage> {
  let decoded: DecodedImage;
  try {
    decoded = await env.decode(file);
  } catch (error) {
    throw new ImageReadError({ cause: error });
  }
  try {
    const size = fitWithin({ width: decoded.width, height: decoded.height });
    let type: OutputType = 'image/jpeg';
    let blob: Blob | null = null;
    if (!options.jpegOnly) {
      blob = await env.encode(decoded.source, size, 'image/png');
      type = chooseFormat(blob.size);
    }
    if (type === 'image/jpeg') blob = await env.encode(decoded.source, size, 'image/jpeg', JPEG_QUALITY);
    if (!blob || blob.size === 0) throw new ImageReadError();
    const data = await blobToBase64(blob);
    let thumbnail = '';
    try {
      thumbnail = env.thumbnail(decoded.source, fitWithin(size, THUMB_SIDE));
    } catch {
      thumbnail = '';
    }
    return { input: { mimeType: type, data }, width: size.width, height: size.height, thumbnail, bytes: blob.size };
  } catch (error) {
    if (error instanceof ImageReadError) throw error;
    throw new ImageReadError({ cause: error });
  } finally {
    decoded.release();
  }
}

export interface BudgetItem {
  input: ImageInput;
  /** The original file, kept so it can be re-encoded as JPEG. */
  source: Blob;
}

/**
 * Keep one request under the size budget. When the images together are too large, re-encode the
 * largest PNGs as JPEG until they fit. Order is preserved. Rejects with `ImagesTooLargeError`.
 */
export async function fitBudget(
  items: BudgetItem[],
  budget: number = REQUEST_IMAGE_BUDGET,
  reencode: (source: Blob) => Promise<ImageInput> = async (source) =>
    (await prepareImage(source, { jpegOnly: true })).input,
): Promise<ImageInput[]> {
  const out = items.map((item) => item.input);
  const total = () => out.reduce((sum, input) => sum + input.data.length, 0);
  if (total() <= budget) return out;
  const largestPngFirst = out
    .map((input, index) => ({ index, size: input.data.length, png: input.mimeType === 'image/png' }))
    .filter((entry) => entry.png)
    .sort((a, b) => b.size - a.size);
  for (const { index } of largestPngFirst) {
    const item = items[index];
    if (!item) continue;
    out[index] = await reencode(item.source);
    if (total() <= budget) return out;
  }
  throw new ImagesTooLargeError();
}

// ---------------------------------------------------------------------------
// Browser implementation
// ---------------------------------------------------------------------------

function decodeWithImageElement(file: Blob): Promise<DecodedImage> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      resolve({
        source: image,
        width: image.naturalWidth,
        height: image.naturalHeight,
        release: () => URL.revokeObjectURL(url),
      });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new ImageReadError());
    };
    image.src = url;
  });
}

function makeCanvas(size: Size): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new ImageReadError();
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  return { canvas, context };
}

/** Let Safari free the canvas backing store straight away. */
function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

export const browserImageEnv: ImageEnv = {
  async decode(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file);
        return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
      } catch {
        // Some formats decode only through an <img> element: fall back.
      }
    }
    return decodeWithImageElement(file);
  },

  encode(source, size, type, quality) {
    const { canvas, context } = makeCanvas(size);
    if (type === 'image/jpeg') {
      // JPEG has no transparency: put transparent areas on white rather than black.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, size.width, size.height);
    }
    context.drawImage(source, 0, 0, size.width, size.height);
    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          releaseCanvas(canvas);
          if (blob) resolve(blob);
          else reject(new ImageReadError());
        },
        type,
        quality,
      );
    });
  },

  thumbnail(source, size) {
    const { canvas, context } = makeCanvas(size);
    context.drawImage(source, 0, 0, size.width, size.height);
    const url = canvas.toDataURL('image/jpeg', 0.75);
    releaseCanvas(canvas);
    return url.startsWith('data:image/') ? url : '';
  },
};
