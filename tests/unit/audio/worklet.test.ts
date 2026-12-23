// The capture worklet runs in an AudioWorkletGlobalScope; here it runs with fake globals.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SOURCE = readFileSync(fileURLToPath(new URL('../../../src/audio/capture.worklet.js', import.meta.url)), 'utf8');

interface Processor {
  port: { onmessage: ((event: { data: unknown }) => void) | null; posted: Array<{ data: unknown; transfer: unknown[] }> };
  process(inputs: Float32Array[][]): boolean;
}
type ProcessorClass = new (options?: unknown) => Processor;

function load(): { name: string; Processor: ProcessorClass } {
  class FakeProcessorBase {
    port = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      posted: [] as Array<{ data: unknown; transfer: unknown[] }>,
      postMessage(data: unknown, transfer: unknown[] = []) {
        // A transferred buffer is detached: keep a copy, then detach it like a browser would.
        const copy = data instanceof Float32Array ? data.slice() : data;
        this.posted.push({ data: copy, transfer });
        for (const item of transfer) if (item instanceof ArrayBuffer) structuredClone(item, { transfer: [item] });
      },
    };
  }
  let registered: { name: string; Processor: ProcessorClass } | null = null;
  const register = (name: string, Processor: ProcessorClass) => {
    registered = { name, Processor };
  };
  new Function('AudioWorkletProcessor', 'registerProcessor', SOURCE)(FakeProcessorBase, register);
  if (!registered) throw new Error('registerProcessor was not called');
  return registered;
}

const quantum = (value: number, channels = 1) => Array.from({ length: channels }, () => new Float32Array(128).fill(value));

describe('capture worklet', () => {
  it('registers the processor the microphone asks for', () => {
    expect(load().name).toBe('mic-capture');
  });

  it('posts batches of the requested size, in order, transferring each buffer', () => {
    const { Processor } = load();
    const processor = new Processor({ processorOptions: { batchSize: 256 } });
    for (let i = 0; i < 5; i++) expect(processor.process([quantum(i / 10)])).toBe(true);
    const posted = processor.port.posted;
    expect(posted).toHaveLength(2);
    for (const message of posted) {
      expect((message.data as Float32Array).length).toBe(256);
      expect(message.transfer[0]).toBeInstanceOf(ArrayBuffer);
    }
    const first = posted[0]?.data as Float32Array;
    expect(first[0]).toBeCloseTo(0, 6);
    expect(first[128]).toBeCloseTo(0.1, 6);
    expect((posted[1]?.data as Float32Array)[0]).toBeCloseTo(0.2, 6);
  });

  it('mixes several input channels down to mono', () => {
    const { Processor } = load();
    const processor = new Processor({ processorOptions: { batchSize: 128 } });
    processor.process([[new Float32Array(128).fill(0.5), new Float32Array(128).fill(-0.1)]]);
    expect((processor.port.posted[0]?.data as Float32Array)[5]).toBeCloseTo(0.2, 6);
  });

  it('keeps running with no input connected, and stops when told to', () => {
    const { Processor } = load();
    const processor = new Processor();
    expect(processor.process([])).toBe(true);
    expect(processor.process([[]])).toBe(true);
    processor.port.onmessage?.({ data: 'stop' });
    expect(processor.process([quantum(0.3)])).toBe(false);
  });

  it('defaults to 1024-sample batches', () => {
    const { Processor } = load();
    const processor = new Processor();
    for (let i = 0; i < 8; i++) processor.process([quantum(0.01)]);
    expect(processor.port.posted).toHaveLength(1);
    expect((processor.port.posted[0]?.data as Float32Array).length).toBe(1024);
  });
});
