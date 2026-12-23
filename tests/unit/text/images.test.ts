import { describe, expect, it, vi } from 'vitest';
import type { ImageInput } from '../../../src/contracts';
import {
  blobToBase64,
  chooseFormat,
  fitBudget,
  fitWithin,
  ImageReadError,
  ImagesTooLargeError,
  JPEG_QUALITY,
  MAX_SIDE,
  PNG_MAX_BYTES,
  prepareImage,
  type DecodedImage,
  type ImageEnv,
} from '../../../src/features/text/images';

describe('fitWithin (scaling arithmetic)', () => {
  it('never upscales', () => {
    expect(fitWithin({ width: 390, height: 844 })).toEqual({ width: 390, height: 844 });
    expect(fitWithin({ width: 10, height: 10 })).toEqual({ width: 10, height: 10 });
    expect(fitWithin({ width: 2048, height: 2048 })).toEqual({ width: 2048, height: 2048 });
  });

  it('caps the longer side at 2048 for portrait screenshots', () => {
    // iPhone 15 Pro screenshot.
    expect(fitWithin({ width: 1179, height: 2556 })).toEqual({ width: Math.round(1179 * (2048 / 2556)), height: 2048 });
  });

  it('caps the longer side at 2048 for landscape images', () => {
    expect(fitWithin({ width: 4032, height: 3024 })).toEqual({ width: 2048, height: 1536 });
  });

  it('keeps the aspect ratio within rounding', () => {
    const out = fitWithin({ width: 3001, height: 7777 });
    expect(out.height).toBe(MAX_SIDE);
    expect(Math.abs(out.width / out.height - 3001 / 7777)).toBeLessThan(0.001);
  });

  it('keeps a very thin image at least 1 px wide', () => {
    expect(fitWithin({ width: 1, height: 100000 })).toEqual({ width: 1, height: 2048 });
  });

  it('honours a custom limit (thumbnails)', () => {
    expect(fitWithin({ width: 1000, height: 500 }, 240)).toEqual({ width: 240, height: 120 });
  });

  it('rounds fractional sizes and rejects nonsense', () => {
    expect(fitWithin({ width: 100.4, height: 50.6 })).toEqual({ width: 100, height: 51 });
    expect(() => fitWithin({ width: 0, height: 10 })).toThrow(RangeError);
    expect(() => fitWithin({ width: Number.NaN, height: 10 })).toThrow(RangeError);
  });
});

describe('chooseFormat', () => {
  it('keeps PNG under about 3 MB and switches to JPEG at or above it', () => {
    expect(chooseFormat(1024)).toBe('image/png');
    expect(chooseFormat(PNG_MAX_BYTES - 1)).toBe('image/png');
    expect(chooseFormat(PNG_MAX_BYTES)).toBe('image/jpeg');
    expect(chooseFormat(PNG_MAX_BYTES * 2)).toBe('image/jpeg');
  });
});

describe('blobToBase64', () => {
  it('returns plain base64 with no data: prefix', async () => {
    const data = await blobToBase64(new Blob(['hello']));
    expect(data).toBe('aGVsbG8=');
  });

  it('handles data larger than one chunk', async () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 256);
    const data = await blobToBase64(new Blob([bytes]));
    expect(Buffer.from(data, 'base64').equals(Buffer.from(bytes))).toBe(true);
  });
});

function fakeEnv(options: { width: number; height: number; pngBytes: number; jpegBytes?: number; failDecode?: boolean }) {
  const released = vi.fn();
  const source = {} as CanvasImageSource;
  const env: ImageEnv & { encode: ReturnType<typeof vi.fn> } = {
    decode: vi.fn(async (): Promise<DecodedImage> => {
      if (options.failDecode) throw new Error('decode failed');
      return { source, width: options.width, height: options.height, release: released };
    }),
    encode: vi.fn(async (_source: CanvasImageSource, _size: unknown, type: string) =>
      new Blob([new Uint8Array(type === 'image/png' ? options.pngBytes : (options.jpegBytes ?? 1000))], { type }),
    ),
    thumbnail: vi.fn(() => 'data:image/jpeg;base64,AAAA'),
  };
  return { env, released };
}

describe('prepareImage', () => {
  it('exports PNG at the scaled size when it stays under the limit', async () => {
    const { env, released } = fakeEnv({ width: 1179, height: 2556, pngBytes: 2000 });
    const out = await prepareImage(new Blob(['x'], { type: 'image/png' }), {}, env);
    expect(out.input.mimeType).toBe('image/png');
    expect(out.height).toBe(2048);
    expect(out.input.data).not.toMatch(/^data:/);
    expect(Buffer.from(out.input.data, 'base64').length).toBe(2000);
    expect(env.encode).toHaveBeenCalledTimes(1);
    expect(env.encode).toHaveBeenCalledWith(expect.anything(), { width: 945, height: 2048 }, 'image/png');
    expect(out.thumbnail).toMatch(/^data:image\/jpeg/);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('falls back to JPEG at quality 0.9 when the PNG is too large', async () => {
    const { env } = fakeEnv({ width: 4000, height: 3000, pngBytes: PNG_MAX_BYTES + 1, jpegBytes: 500 });
    const out = await prepareImage(new Blob(['x']), {}, env);
    expect(out.input.mimeType).toBe('image/jpeg');
    expect(env.encode).toHaveBeenLastCalledWith(expect.anything(), { width: 2048, height: 1536 }, 'image/jpeg', JPEG_QUALITY);
    expect(Buffer.from(out.input.data, 'base64').length).toBe(500);
  });

  it('can skip PNG entirely', async () => {
    const { env } = fakeEnv({ width: 100, height: 100, pngBytes: 10 });
    const out = await prepareImage(new Blob(['x']), { jpegOnly: true }, env);
    expect(out.input.mimeType).toBe('image/jpeg');
    expect(env.encode).toHaveBeenCalledTimes(1);
  });

  it('rejects an undecodable file with ImageReadError and the plain message', async () => {
    const { env } = fakeEnv({ width: 1, height: 1, pngBytes: 1, failDecode: true });
    const error = await prepareImage(new Blob(['not an image']), {}, env).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImageReadError);
    expect((error as Error).message).toBe('This image could not be read.');
  });

  it('rejects when encoding fails and still releases the decoded image', async () => {
    const { env, released } = fakeEnv({ width: 10, height: 10, pngBytes: 1 });
    env.encode.mockRejectedValueOnce(new Error('canvas too large'));
    await expect(prepareImage(new Blob(['x']), {}, env)).rejects.toBeInstanceOf(ImageReadError);
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('still succeeds without a thumbnail', async () => {
    const { env } = fakeEnv({ width: 10, height: 10, pngBytes: 1 });
    env.thumbnail = () => {
      throw new Error('no canvas');
    };
    const out = await prepareImage(new Blob(['x']), {}, env);
    expect(out.thumbnail).toBe('');
  });
});

describe('fitBudget', () => {
  const png = (size: number, tag: string): ImageInput => ({ mimeType: 'image/png', data: tag.padEnd(size, 'A') });

  it('passes images through unchanged and in order when under budget', async () => {
    const items = [png(10, 'a'), png(10, 'b')].map((input) => ({ input, source: new Blob() }));
    const reencode = vi.fn();
    expect(await fitBudget(items, 100, reencode)).toEqual([items[0]!.input, items[1]!.input]);
    expect(reencode).not.toHaveBeenCalled();
  });

  it('re-encodes the largest PNG first until the request fits', async () => {
    const sources = [new Blob(['0']), new Blob(['1']), new Blob(['2'])];
    const items = [png(30, 'a'), png(60, 'b'), png(20, 'c')].map((input, i) => ({ input, source: sources[i]! }));
    const reencode = vi.fn(async (): Promise<ImageInput> => ({ mimeType: 'image/jpeg', data: 'J'.repeat(5) }));
    const out = await fitBudget(items, 60, reencode);
    expect(reencode).toHaveBeenCalledTimes(1);
    expect(reencode).toHaveBeenCalledWith(sources[1]);
    expect(out.map((i) => i.mimeType)).toEqual(['image/png', 'image/jpeg', 'image/png']);
  });

  it('gives up with ImagesTooLargeError', async () => {
    const items = [{ input: png(100, 'a'), source: new Blob() }];
    const reencode = vi.fn(async (): Promise<ImageInput> => ({ mimeType: 'image/jpeg', data: 'J'.repeat(90) }));
    await expect(fitBudget(items, 50, reencode)).rejects.toBeInstanceOf(ImagesTooLargeError);
  });
});
