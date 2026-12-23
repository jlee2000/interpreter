import { describe, expect, it } from 'vitest';
import { encodeWav, WAV_HEADER_BYTES } from '../../../src/audio';
import { wavSamples } from '../../lib/at';

describe('encodeWav', () => {
  const pcm = new Int16Array([0, 1, -1, 32767, -32768, 1234, -4321]);
  const wav = encodeWav(pcm, 16000);
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const ascii = (offset: number) => String.fromCharCode(...wav.subarray(offset, offset + 4));

  it('writes a 44-byte header for mono 16-bit PCM', () => {
    expect(WAV_HEADER_BYTES).toBe(44);
    expect(wav.byteLength).toBe(44 + pcm.length * 2);
    expect(ascii(0)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(wav.byteLength - 8);
    expect(ascii(8)).toBe('WAVE');
    expect(ascii(12)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000); // byte rate
    expect(view.getUint16(32, true)).toBe(2); // block align
    expect(view.getUint16(34, true)).toBe(16);
    expect(ascii(36)).toBe('data');
    expect(view.getUint32(40, true)).toBe(pcm.length * 2);
  });

  it('stores the samples little-endian, unchanged', () => {
    expect(Array.from(wavSamples(wav))).toEqual(Array.from(pcm));
    expect(view.getInt16(44 + 3 * 2, true)).toBe(32767);
  });

  it('records other sample rates and an empty file', () => {
    const other = encodeWav(new Int16Array(0), 44100);
    const v = new DataView(other.buffer);
    expect(other.byteLength).toBe(44);
    expect(v.getUint32(24, true)).toBe(44100);
    expect(v.getUint32(28, true)).toBe(88200);
    expect(v.getUint32(40, true)).toBe(0);
  });
});
