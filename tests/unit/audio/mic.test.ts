import { afterEach, describe, expect, it, vi } from 'vitest';
import { MicError } from '../../../src/contracts';
import { createMicSource, FRAME_SAMPLES, MIC_CONSTRAINTS, pcm16ToFloat, toMicError, workletLoadError } from '../../../src/audio';
import { db, sine, toneAmplitude } from './helpers/signals';
import { domError, FakeContext, FakeDocument, FakeMediaDevices, FakeWorkletNode, hostFor } from './fakes';

function setup(
  options: { context?: FakeContext | null; secure?: boolean; worklet?: boolean; media?: FakeMediaDevices | null; doc?: FakeDocument } = {},
) {
  const context = options.context === undefined ? new FakeContext(48000, 'suspended') : options.context;
  const host = hostFor(context);
  const media = options.media === undefined ? new FakeMediaDevices() : options.media;
  const doc = options.doc ?? new FakeDocument();
  const nodes: FakeWorkletNode[] = [];
  const mic = createMicSource({
    document: doc,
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
  return { context, host, media, mic, nodes, frames, errors, doc };
}

/** Feed `seconds` of a tone through the worklet port in 1024-sample batches. */
function feedTone(node: FakeWorkletNode | undefined, rate: number, seconds: number, frequency = 1000) {
  const tone = sine(frequency, seconds, rate, 0.5);
  for (let i = 0; i < tone.length; i += 1024) node?.port.deliver(tone.slice(i, i + 1024));
}

/** Let `ms` of fake time pass while the worklet keeps sending (one 1024-sample batch per 20 ms). */
async function flowing(node: FakeWorkletNode | undefined, ms: number) {
  for (let t = 0; t < ms; t += 20) {
    node?.port.deliver(new Float32Array(1024));
    await vi.advanceTimersByTimeAsync(20);
  }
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

  it('A-12: a worklet that cannot be fetched (a newer build replaced it) is app-updated, and the microphone is released', async () => {
    const context = new FakeContext();
    if (context.audioWorklet) {
      context.audioWorklet.addModule = () => Promise.reject(domError('AbortError', "Unable to load a worklet's module."));
    }
    const { media, mic } = setup({ context });
    await expect(mic.start()).rejects.toMatchObject({ kind: 'app-updated' });
    expect(media?.streams[0]?.tracks[0]?.stopped).toBe(true);
    expect(mic.running).toBe(false);
  });

  it('A-12: a later start loads the worklet again (the failed load is not cached)', async () => {
    const context = new FakeContext();
    let fail = true;
    const addModule = context.audioWorklet?.addModule;
    if (context.audioWorklet) {
      context.audioWorklet.addModule = (url: string) => (fail ? Promise.reject(domError('TypeError', 'Load failed')) : (addModule?.(url) ?? Promise.resolve()));
    }
    const { mic } = setup({ context });
    await expect(mic.start()).rejects.toMatchObject({ kind: 'app-updated' });
    fail = false;
    await mic.start();
    expect(mic.running).toBe(true);
  });

  it.each([
    [domError('AbortError', "Unable to load a worklet's module."), 'app-updated'],
    [domError('TypeError', 'Load failed'), 'app-updated'],
    [domError('NetworkError', 'A network error occurred.'), 'app-updated'],
    [domError('Error', 'Failed to fetch module (404)'), 'app-updated'],
    [domError('SyntaxError', 'Unexpected token'), 'unsupported'],
    [domError('InvalidStateError', 'The context is closed'), 'unknown'],
  ] as const)('A-12: classifies a worklet load failure %#', (error, kind) => {
    expect(workletLoadError(error).kind).toBe(kind);
  });

  it('A-12: keeps unsupported for a browser whose AudioWorklet has no addModule', async () => {
    const context = new FakeContext();
    (context as unknown as { audioWorklet: object }).audioWorklet = {};
    await expect(setup({ context }).mic.start()).rejects.toMatchObject({ kind: 'unsupported' });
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
    const { mic, errors, nodes } = setup({ context });
    await mic.start();
    context.resumeTo = 'interrupted';
    context.setState('interrupted');
    context.setState('running');
    await flowing(nodes[0], 5000);
    expect(errors).toHaveLength(0);
    expect(mic.running).toBe(true);
  });

  it('A-04: a context left suspended while running gets one resume, then reports interrupted after the grace', async () => {
    vi.useFakeTimers();
    const context = new FakeContext();
    const { mic, errors } = setup({ context });
    await mic.start();
    const resumes = context.resumeCalls;
    context.resumeTo = 'suspended';
    context.setState('suspended');
    expect(context.resumeCalls).toBe(resumes + 1);
    await vi.advanceTimersByTimeAsync(999);
    expect(errors).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(errors.map((e) => e.kind)).toEqual(['interrupted']);
    expect(mic.running).toBe(false);
    // One attempt only: the failing resume was not hammered.
    expect(context.resumeCalls).toBe(resumes + 1);
  });

  it('A-04: a context that resumes on the first attempt is not an error', async () => {
    vi.useFakeTimers();
    const context = new FakeContext();
    const { mic, errors, nodes } = setup({ context });
    await mic.start();
    context.resumeTo = 'running';
    context.setState('suspended'); // the resume brings it straight back
    expect(context.state).toBe('running');
    await flowing(nodes[0], 4000);
    expect(errors).toHaveLength(0);
    expect(mic.running).toBe(true);
  });

  it('A-04: a track that stays muted for more than 3 s reports interrupted; a short mute does not', async () => {
    vi.useFakeTimers();
    const { mic, errors, nodes, media } = setup({ context: new FakeContext() });
    await mic.start();
    const track = media?.streams[0]?.tracks[0];
    track?.setMuted(true);
    await flowing(nodes[0], 2000);
    track?.setMuted(false);
    await flowing(nodes[0], 3000);
    expect(errors).toHaveLength(0);
    track?.setMuted(true);
    await flowing(nodes[0], 2980);
    expect(errors).toHaveLength(0);
    await flowing(nodes[0], 40);
    expect(errors.map((e) => e.kind)).toEqual(['interrupted']);
    expect(errors[0]?.message).toContain('muted');
    expect(track?.stopped).toBe(true);
  });

  it('A-04: no frame from the worklet for 3 s while running and visible reports interrupted', async () => {
    vi.useFakeTimers();
    const { mic, errors, nodes } = setup({ context: new FakeContext() });
    await mic.start();
    await flowing(nodes[0], 2000);
    expect(errors).toHaveLength(0);
    // The worklet goes quiet.
    await vi.advanceTimersByTimeAsync(2900);
    expect(errors).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(errors.map((e) => e.kind)).toEqual(['interrupted']);
    expect(mic.running).toBe(false);
  });

  it('A-04: decides nothing while the page is hidden, and tries to resume when it is visible again', async () => {
    vi.useFakeTimers();
    const context = new FakeContext();
    const doc = new FakeDocument();
    const { mic, errors, nodes } = setup({ context, doc });
    await mic.start();
    // Screen locked: hidden, context suspended, no frames, for a minute.
    doc.setVisible(false);
    context.resumeTo = 'suspended';
    context.setState('suspended');
    const resumesWhileHidden = context.resumeCalls;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(errors).toHaveLength(0);
    expect(mic.running).toBe(true);
    // Unlocked: one resume attempt, and it works.
    context.resumeTo = 'running';
    doc.setVisible(true);
    expect(context.resumeCalls).toBe(resumesWhileHidden + 1);
    expect(context.state).toBe('running');
    await flowing(nodes[0], 4000);
    expect(errors).toHaveLength(0);
    expect(mic.running).toBe(true);
  });

  it('A-04: back on screen with a context that will not resume, reports interrupted after the grace', async () => {
    vi.useFakeTimers();
    const context = new FakeContext();
    const doc = new FakeDocument();
    const { mic, errors } = setup({ context, doc });
    await mic.start();
    doc.setVisible(false);
    context.resumeTo = 'suspended';
    context.setState('suspended');
    await vi.advanceTimersByTimeAsync(30_000);
    doc.setVisible(true);
    await vi.advanceTimersByTimeAsync(999);
    expect(errors).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(errors.map((e) => e.kind)).toEqual(['interrupted']);
  });

  it('A-04: a frame stall while hidden is forgiven: after becoming visible capture gets a fresh 3 s', async () => {
    vi.useFakeTimers();
    const doc = new FakeDocument();
    const { mic, errors, nodes } = setup({ context: new FakeContext(), doc });
    await mic.start();
    doc.setVisible(false);
    await vi.advanceTimersByTimeAsync(20_000);
    doc.setVisible(true);
    await vi.advanceTimersByTimeAsync(2500);
    expect(errors).toHaveLength(0);
    await flowing(nodes[0], 3000);
    expect(errors).toHaveLength(0);
    expect(mic.running).toBe(true);
  });

  it('A-04: start gives up with unknown when the context does not resume within 5 s, releasing the microphone', async () => {
    vi.useFakeTimers();
    const context = new FakeContext(48000, 'suspended');
    context.resume = () => {
      context.resumeCalls++;
      return new Promise<void>(() => undefined); // iOS leaves it pending
    };
    const { mic, media } = setup({ context });
    const started = mic.start().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(4999);
    expect(mic.running).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const error = await started;
    expect(error).toBeInstanceOf(MicError);
    expect((error as MicError).kind).toBe('unknown');
    expect(media?.streams[0]?.tracks[0]?.stopped).toBe(true);
    // A later start (the next tap) can try again.
    context.resume = () => {
      context.setState('running');
      return Promise.resolve();
    };
    await mic.start();
    expect(mic.running).toBe(true);
  });

  it('A-04: start gives up when the worklet never loads', async () => {
    vi.useFakeTimers();
    const context = new FakeContext();
    if (context.audioWorklet) context.audioWorklet.addModule = () => new Promise<void>(() => undefined);
    const { mic } = setup({ context });
    const started = mic.start().catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(((await started) as MicError).kind).toBe('unknown');
  });

  it('A-04: a context that resolved its resume but is still suspended at start is caught by the first check', async () => {
    vi.useFakeTimers();
    const context = new FakeContext(48000, 'suspended');
    context.resumeTo = 'suspended'; // resume() resolves, the state does not change
    const { mic, errors } = setup({ context });
    await mic.start();
    expect(mic.running).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(errors.map((e) => e.kind)).toEqual(['interrupted']);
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
