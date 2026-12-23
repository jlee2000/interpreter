// Minimal PCM WAV reading and writing with Node built-ins only.
// Samples are handled as Float32 in [-1, 1); files are always 16-bit little-endian PCM.

export interface PcmAudio {
  sampleRate: number;
  samples: Float32Array;
}

/**
 * Reads a 16-bit PCM WAV file, walking the RIFF chunks so that extra chunks
 * (afconvert writes a `FLLR` padding chunk) are skipped. Mono only.
 */
export function readWav(buf: Buffer): PcmAudio {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Not a RIFF/WAVE file');
  }
  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bits = 0;
  let format = 0;
  let data: Buffer | undefined;
  while (offset + 8 <= buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
    } else if (id === 'data') {
      data = buf.subarray(body, Math.min(buf.length, body + size));
    }
    // Chunks are padded to an even length.
    offset = body + size + (size % 2);
  }
  if (format !== 1 || bits !== 16 || channels !== 1 || !data) {
    throw new Error(
      `Unsupported WAV: format=${format} bits=${bits} channels=${channels} data=${Boolean(data)}`,
    );
  }
  const count = Math.floor(data.length / 2);
  const samples = new Float32Array(count);
  for (let i = 0; i < count; i++) samples[i] = data.readInt16LE(i * 2) / 32768;
  return { sampleRate, samples };
}

/** Quantises one float sample to a 16-bit integer with rounding and clipping. */
export function toInt16(x: number): number {
  return Math.max(-32768, Math.min(32767, Math.round(x * 32768)));
}

/** Writes a canonical 44-byte-header, 16-bit, mono PCM WAV. */
export function encodeWav(samples: Float32Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // fmt chunk size
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byte rate
  buf.writeUInt16LE(2, 32); // block align
  buf.writeUInt16LE(16, 34); // bits per sample
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  let offset = 44;
  for (const s of samples) {
    buf.writeInt16LE(toInt16(s), offset);
    offset += 2;
  }
  return buf;
}
