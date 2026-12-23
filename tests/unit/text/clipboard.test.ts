// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyText, readClipboard } from '../../../src/features/text/clipboard';

function setClipboard(value: unknown) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value });
}

afterEach(() => {
  Reflect.deleteProperty(document, 'execCommand');
});

describe('copyText', () => {
  it('uses the async clipboard API when it exists', async () => {
    const writeText = vi.fn(async () => {});
    setClipboard({ writeText });
    expect(await copyText('こんにちは')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('こんにちは');
  });

  it('falls back to a hidden textarea and execCommand when the API is missing', async () => {
    setClipboard(undefined);
    let copied = '';
    const execCommand = vi.fn((command: string) => {
      const area = document.querySelector('textarea');
      copied = area?.value ?? '';
      return command === 'copy';
    });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
    expect(await copyText('またね')).toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(copied).toBe('またね');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('falls back when writeText is refused, and reports failure when both fail', async () => {
    setClipboard({ writeText: vi.fn(async () => Promise.reject(new Error('denied'))) });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => false) });
    expect(await copyText('x')).toBe(false);
  });
});

describe('readClipboard', () => {
  const item = (types: Record<string, Blob>) => ({
    types: Object.keys(types),
    getType: vi.fn(async (type: string) => types[type]!),
  });

  it('prefers an image from clipboard.read()', async () => {
    const image = new Blob(['png'], { type: 'image/png' });
    setClipboard({ read: vi.fn(async () => [item({ 'image/png': image })]), readText: vi.fn() });
    expect(await readClipboard()).toEqual({ kind: 'images', files: [image] });
  });

  it('takes text from clipboard.read() when there is no image', async () => {
    setClipboard({ read: vi.fn(async () => [item({ 'text/plain': new Blob(['やあ']) })]), readText: vi.fn() });
    expect(await readClipboard()).toEqual({ kind: 'text', text: 'やあ' });
  });

  it('falls back to readText() when read() is missing', async () => {
    setClipboard({ readText: vi.fn(async () => 'hello') });
    expect(await readClipboard()).toEqual({ kind: 'text', text: 'hello' });
  });

  it('reports a refusal without asking twice', async () => {
    const readText = vi.fn();
    const refusal = Object.assign(new Error('denied'), { name: 'NotAllowedError' });
    setClipboard({ read: vi.fn(async () => Promise.reject(refusal)), readText });
    expect(await readClipboard()).toEqual({ kind: 'refused' });
    expect(readText).not.toHaveBeenCalled();
  });

  it('reports a refusal when there is no clipboard API', async () => {
    setClipboard(undefined);
    expect(await readClipboard()).toEqual({ kind: 'refused' });
  });
});
