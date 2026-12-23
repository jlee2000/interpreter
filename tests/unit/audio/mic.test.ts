import { afterEach, describe, expect, it, vi } from 'vitest';
import { MicError } from '../../../src/contracts';
import { createMicSource, FRAME_SAMPLES, MIC_CONSTRAINTS, pcm16ToFloat, toMicError } from '../../../src/audio';
import { db, sine, toneAmplitude } from './helpers/signals';
import { domError, FakeContext, FakeMediaDevices, FakeWorkletNode, hostFor } from './fakes';

function setup(options: { context?: FakeContext | null; secure?: boolean; worklet?: boolean; media?: FakeMediaDevices | null } = {}) {
  const context = options.context === undefined ? new FakeContext(48000, 'suspended') : options.context;
  const host = hostFor(context);
  const media = options.media === undefined ? new FakeMediaDevices() : options.media;
  const nodes: FakeWorkletNode[] = [];
  const mic = createMicSource({
    host,
    mediaDevices: media as unknown as MediaDevices | null,
    isSecureContext: () => options.secure ?? true,
    createWorkletNode:
      options.worklet === false
        ? null
        : (_ctx, name, nodeOptions) => {
            const node = new FakeWorkletNode(name, nodeOptions);
            nodes.push(node);
            return node as unknown as AudioWorkletNode;
          },
    workletUrl: 'capture.worklet.js',
  });
  const frames: Int16Array[] = [];
  const errors: MicError[] = [];
  mic.onFrame((frame) => frames.push(frame));
  mic.onError((error) => errors.push(error));
  return { context, host, media, mic, nodes, frames, errors };
}

/** Feed `seconds` of a tone through the worklet port in 1024-sample batches. */
function feedTone(node: FakeWorkletNode | undefined, rate: number, seconds: number, frequency = 1000) {
  const tone = sine(frequency, seconds, rate, 0.5);
  for (let i = 0; i < tone.length; i += 1024) node?.port.deliver(tone.slice(i, i + 1024));
}

afterEach(() => {
  vi.useRealTimers();
});

describe('microphone start', () => {
  it('calls getUserMedia and resumes the context synchronously, before the first await', () => {
    const { context, media, mic } = setup({ media: Object.assign(new FakeMediaDevices(), { auto: null }) });
    void mic.start();
    // Nothing has been awaited yet: both happened inside the (simulated) tap.
    expect(media?.calls).toHaveLength(1);
    expect(media?.calls[0]).toEqual(MIC_CONSTRAINTS);
    expect(context?.resumeCalls).toBe(1);
  });

  it('asks for echo cancellation, noise suppression, gain control and one channel', () => {
    expect(MIC_CONSTRAINTS.audio).toEqual({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    });
  });

  it.each([48000, 44100])('captures at %i Hz and emits 16 kHz frames of exactly 1600 samples', async (rate) => {
    const { context, mic, nodes, frames } = setup({ context: new FakeContext(rate) });
    await mic.start();
    expect(mic.running).toBe(true);
    const node = nodes[0];
    expect(node?.name).toBe('mic-capture');
    expect(context?.audioWorklet?.modules).toEqual(['capture.worklet.js']);
    // Pulled by the destination through a silent gain.
    const sink = node?.connections[0] as { gain: { value: number }; connections: unknown[] };
    expect(sink.gain.value).toBe(0);
    expect(sink.connections).toContain(context?.destination);
    feedTone(node, rate, 1);
    expect(frames.length).toBeGreaterThanOrEqual(9);
    for (const frame of frames) expect(frame.length).toBe(FRAME_SAMPLES);
    const joined = pcm16ToFloat(Int16Array.from(frames.flatMap((f) => Array.from(f))));
    expect(Math.abs(db(toneAmplitude(joined, 1000, 16000, 400, joined.length - 400)) - db(0.5))).toBeLessThan(0.1);
  });

  it('is a no-op when called again while starting or running', async () => {
    const { media, mic } = setup({ media: Object.assign(new FakeMediaDevices(), { auto: null }) });
    const first = mic.start();
    const second = mic.start();
    expect(second).toBe(first);
    media?.grant();
    await first;
    await mic.start();
    expect(media?.calls).toHaveLength(1);
  });

  it('restarts after stop, outside a tap, on the same context, loading the worklet once', async () => {
    const { context, host, media, mic, nodes } = setup();
    await mic.start();
    mic.stop();
    await mic.start();
    expect(mic.running).toBe(true);
    expect(media?.calls).toHaveLength(2);
    expect(host.created).toBe(1);
    expect(context?.audioWorklet?.modules).toHaveLength(1);
    expect(nodes).toHaveLength(2);
  });
});

describe('microphone errors', () => {
  it('reports an insecure page without asking for the microphone', async () => {
    const { media, mic } = setup({ secure: false });
    await expect(mic.start()).rejects.toMatchObject({ kind: 'insecure-context' });
    expect(media?.calls).toHaveLength(0);
  });

  it('reports unsupported without mediaDevices, without AudioWorklet, or without AudioContext', async () => {
    await expect(setup({ media: null }).mic.start()).rejects.toMatchObject({ kind: 'unsupported' });
    await expect(setup({ worklet: false }).mic.start()).rejects.toMatchObject({ kind: 'unsupported' });
    await expect(setup({ context: null }).mic.start()).rejects.toMatchObject({ kind: 'unsupported' });
    const noWorklet = new FakeContext();
    noWorklet.audioWorklet = undefined;
    await expect(setup({ context: noWorklet }).mic.start()).rejects.toMatchObject({ kind: 'unsupported' });
  });

  it.each([
    ['NotAllowedError', 'permission-denied'],
    ['SecurityError', 'permission-denied'],
    ['NotFoundError', 'no-device'],
    ['OverconstrainedError', 'no-device'],
    ['NotReadableError', 'interrupted'],
    ['AbortError', 'unknown'],
    ['TypeError', 'unknown'],
  ])('maps a getUserMedia %s to %s', async (name, kind) => {
    const { mic } = setup({ media: Object.assign(new FakeMediaDevices(), { auto: { reject: domError(name) } }) });
    const error = await mic.start().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MicError);
    expect((error as MicError).kind).toBe(kind);
    expect(mic.running).toBe(false);
  });

  it('maps plain objects and strings too', () => {
    expect(toMicError({ name: 'OverconstrainedError', constraint: 'channelCount' }).kind).toBe('no-device');
    expect(toMicError('nope').kind).toBe('unknown');
    const already = new MicError('no-device', 'x');
    expect(toMicError(already)).toBe(already);
  });

  it('reports a worklet that cannot load as unsupported and releases the microphone', async () => {
    const context = new FakeContext();
    if (context.audioWorklet) context.audioWorklet.addModule = () => Promise.reject(domError('AbortError'));
    const { media, mic } = setup({ context });
    await expect(mic.start()).rejects.toMatchObject({ kind: 'unsupported' });
    expect(media?.streams[0]?.tracks[0]?.stopped).toBe(true);
  });

  it('survives the permission prompt again on a later start: a refusal, then a grant', async () => {
    const media = Object.assign(new FakeMediaDevices(), { auto: null });
    const { mic } = setup({ media });
    let started = mic.start();
    media.grant();
    await started;
    mic.stop();
    started = mic.start();
    media.deny(domError('NotAllowedError'));
    await expect(started).rejects.toMatchObject({ kind: 'permission-denied' });
    expect(mic.running).toBe(false);
    started = mic.start();
    media.grant();
    await started;
    expect(mic.running).toBe(true);
  });
});

describe('microphone stop and interruptions', () => {
  it('stop releases the tracks and the nodes, keeps the context, and no frame arrives after it', async () => {
    const { context, media, mic, nodes, frames } = setup();
    await mic.start();
    const node = nodes[0];
    mic.stop();
    expect(mic.running).toBe(false);
    expect(media?.streams[0]?.tracks[0]?.stopped).toBe(true);
    expect(node?.disconnected).toBe(true);
    expect(node?.port.posted).toContain('stop');
    expect(context?.state).not.toBe('closed');
    feedTone(node, 48000, 0.5);
    expect(frames).toHaveLength(0);
  });

  it('stop during the permission prompt cancels cleanly: the late stream is released at once', async () => {
    const media = Object.assign(new FakeMediaDevices(), { auto: null });
    const { mic, errors } = setup({ media });
    const started = mic.start();
    mic.stop();
    const stream = media.grant();
    await started;
    expect(stream.tracks[0]?.stopped).toBe(true);
    expect(mic.running).toBe(false);
    expect(errors).toHaveLength(0);
  });

  it('a track that ends after start reports interrupted and releases the microphone', async () => {
    const { media, mic, errors } = setup();
    await mic.start();
    media?.streams[0]?.tracks[0]?.end();
    expect(errors.map((e) => e.kind)).toEqual(['interrupted']);
    expect(mic.running).toBe(false);
    expect(media?.streams[0]?.tracks[0]?.stopped).toBe(true);
  });

  it('a context that stays interrupted reports interrupted after a short grace', async () => {
    vi.useFakeTimers();
    const context = new FakeContext();
    const { mic, errors } = setup({ context });
    await mic.start();
    context.resumeTo = 'interrupted';
    context.setState('interrupted');
    expect(context.resumeCalls).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(999);
    expect(errors).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(errors.map((e) => e.kind)).toEqual(['interrupted']);
    expect(mic.running).toBe(false);
  });

  it('a context that comes straight back from interrupted is not an error', async () => {
    vi.useFakeTimers();
    const context = new FakeContext();
    const { mic, errors } = setup({ context });
    await mic.start();
    context.resumeTo = 'interrupted';
    context.setState('interrupted');
    context.setState('running');
    await vi.advanceTimersByTimeAsync(5000);
    expect(errors).toHaveLength(0);
    expect(mic.running).toBe(true);
  });

  it('removes its listeners on stop', async () => {
    const context = new FakeContext();
    const { media, mic } = setup({ context });
    await mic.start();
    expect(context.listenerCount('statechange')).toBe(1);
    mic.stop();
    expect(context.listenerCount('statechange')).toBe(0);
    expect(media?.streams[0]?.tracks[0]?.listenerCount('ended')).toBe(0);
  });
});
