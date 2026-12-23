// Fakes for the browser audio APIs: just enough of AudioContext, AudioWorkletNode,
// MediaStream and speechSynthesis for the audio modules' unit tests.
import { createAudioContextHost, type AudioContextHost } from '../../../src/audio';

type Listener = () => void;

class FakeEventTarget {
  private listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, listener: Listener) {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }
  removeEventListener(type: string, listener: Listener) {
    this.listeners.get(type)?.delete(listener);
  }
  dispatch(type: string) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener();
  }
  listenerCount(type: string) {
    return this.listeners.get(type)?.size ?? 0;
  }
}

export class FakeBuffer {
  readonly data: Float32Array;
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.data = new Float32Array(length);
  }
  get duration() {
    return this.length / this.sampleRate;
  }
  getChannelData() {
    return this.data;
  }
}

export class FakeNode {
  connections: unknown[] = [];
  disconnected = false;
  connect(target: unknown) {
    this.connections.push(target);
    return target;
  }
  disconnect() {
    this.disconnected = true;
    this.connections = [];
  }
}

export class FakeSource extends FakeNode {
  buffer: FakeBuffer | null = null;
  startedAt: number | null = null;
  stopped = false;
  ended = false;
  onended: (() => void) | null = null;
  start(when = 0) {
    this.startedAt = when;
  }
  stop() {
    this.stopped = true;
  }
}

export class FakePort {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  posted: unknown[] = [];
  postMessage(message: unknown) {
    this.posted.push(message);
  }
  /** Deliver a message from the processor to the main thread. */
  deliver(data: unknown) {
    this.onmessage?.({ data });
  }
}

export class FakeWorkletNode extends FakeNode {
  port = new FakePort();
  constructor(
    readonly name: string,
    readonly options: unknown,
  ) {
    super();
  }
}

export class FakeContext extends FakeEventTarget {
  currentTime = 0;
  state: AudioContextState = 'running';
  sampleRate: number;
  destination = new FakeNode();
  sources: FakeSource[] = [];
  resumeCalls = 0;
  audioWorklet: { addModule: (url: string) => Promise<void>; modules: string[] } | undefined;
  /** What `resume()` leaves the state as. */
  resumeTo: AudioContextState = 'running';

  constructor(sampleRate = 48000, state: AudioContextState = 'running') {
    super();
    this.sampleRate = sampleRate;
    this.state = state;
    const modules: string[] = [];
    this.audioWorklet = {
      modules,
      addModule: (url: string) => {
        modules.push(url);
        return Promise.resolve();
      },
    };
  }
  createBuffer(channels: number, length: number, rate: number) {
    return new FakeBuffer(channels, length, rate);
  }
  createBufferSource() {
    const source = new FakeSource();
    this.sources.push(source);
    return source;
  }
  createGain() {
    const node = new FakeNode() as FakeNode & { gain: { value: number } };
    node.gain = { value: 1 };
    return node;
  }
  createMediaStreamSource(stream: unknown) {
    const node = new FakeNode() as FakeNode & { stream: unknown };
    node.stream = stream;
    return node;
  }
  resume() {
    this.resumeCalls++;
    this.setState(this.resumeTo);
    return Promise.resolve();
  }
  setState(state: AudioContextState) {
    if (state === this.state) return;
    this.state = state;
    this.dispatch('statechange');
  }
  /** Move the clock and fire `ended` for every source whose sound is over. */
  advance(seconds: number) {
    this.currentTime += seconds;
    for (const source of this.sources) {
      if (source.ended || source.stopped || source.startedAt === null || !source.buffer) continue;
      if (source.startedAt + source.buffer.duration <= this.currentTime + 1e-9) {
        source.ended = true;
        source.onended?.();
      }
    }
  }
}

export function hostFor(context: FakeContext | null): AudioContextHost & { created: number } {
  let created = 0;
  const host = createAudioContextHost(() => {
    created++;
    return context as unknown as AudioContext;
  });
  Object.defineProperty(host, 'created', { get: () => created });
  return host as AudioContextHost & { created: number };
}

// ---------- Media streams ----------

export class FakeTrack extends FakeEventTarget {
  stopped = false;
  muted = false;
  readonly kind = 'audio';
  stop() {
    this.stopped = true;
  }
  /** The system ended the track. */
  end() {
    this.dispatch('ended');
  }
  /** The system muted or unmuted the track (a call, Siri, the screen locking). */
  setMuted(muted: boolean) {
    this.muted = muted;
    this.dispatch(muted ? 'mute' : 'unmute');
  }
}

/** The part of `document` the microphone and the wake lock watch. */
export class FakeDocument extends FakeEventTarget {
  visibilityState: 'visible' | 'hidden' = 'visible';
  setVisible(visible: boolean) {
    this.visibilityState = visible ? 'visible' : 'hidden';
    this.dispatch('visibilitychange');
  }
}

export class FakeStream {
  readonly tracks = [new FakeTrack()];
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks;
  }
}

/** getUserMedia that resolves or rejects when the test says so. */
export class FakeMediaDevices {
  calls: MediaStreamConstraints[] = [];
  streams: FakeStream[] = [];
  private pending: Array<{ resolve: (s: FakeStream) => void; reject: (e: unknown) => void }> = [];
  /** When set, each call settles at once this way. */
  auto: 'grant' | { reject: unknown } | null = 'grant';

  getUserMedia = (constraints: MediaStreamConstraints): Promise<MediaStream> => {
    this.calls.push(constraints);
    return new Promise((resolve, reject) => {
      const entry = {
        resolve: (s: FakeStream) => resolve(s as unknown as MediaStream),
        reject,
      };
      if (this.auto === 'grant') {
        const stream = new FakeStream();
        this.streams.push(stream);
        entry.resolve(stream);
      } else if (this.auto && typeof this.auto === 'object') {
        reject(this.auto.reject);
      } else {
        this.pending.push(entry);
      }
    });
  };

  grant(): FakeStream {
    const stream = new FakeStream();
    this.streams.push(stream);
    this.pending.shift()?.resolve(stream);
    return stream;
  }

  deny(error: unknown) {
    this.pending.shift()?.reject(error);
  }
}

export function domError(name: string, message = name): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

// ---------- Speech synthesis ----------

export class FakeUtterance {
  lang = '';
  voice: SpeechSynthesisVoice | null = null;
  rate = 1;
  pitch = 1;
  volume = 1;
  onstart: (() => void) | null = null;
  onend: (() => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  constructor(readonly text: string) {}
}

export function voice(lang: string, name: string, options: { local?: boolean; isDefault?: boolean } = {}): SpeechSynthesisVoice {
  return {
    lang,
    name,
    voiceURI: name,
    localService: options.local ?? true,
    default: options.isDefault ?? false,
  } as SpeechSynthesisVoice;
}

/**
 * A speechSynthesis that plays one utterance at a time when the test says so.
 * `behaviour` decides what happens on speak: start and wait for `finishCurrent()`, never
 * fire any event, or start and never fire `end`.
 */
export class FakeSynth extends FakeEventTarget {
  voices: SpeechSynthesisVoice[] = [];
  queue: FakeUtterance[] = [];
  spoken: FakeUtterance[] = [];
  speaking = false;
  paused = false;
  cancels = 0;
  behaviour: 'normal' | 'silent' | 'no-end' = 'normal';
  onvoiceschanged: (() => void) | null = null;

  get pending() {
    return this.queue.length > (this.speaking ? 1 : 0);
  }
  getVoices() {
    return this.voices;
  }
  setVoices(voices: SpeechSynthesisVoice[]) {
    this.voices = voices;
    this.dispatch('voiceschanged');
  }
  speak(utterance: FakeUtterance) {
    this.spoken.push(utterance);
    if (this.behaviour === 'silent') return;
    this.queue.push(utterance);
    if (!this.speaking) this.startNext();
  }
  private startNext() {
    const next = this.queue[0];
    if (!next) {
      this.speaking = false;
      return;
    }
    this.speaking = true;
    next.onstart?.();
  }
  /** The current utterance finishes normally. */
  finishCurrent() {
    const current = this.queue.shift();
    if (!current) return;
    if (this.behaviour !== 'no-end') current.onend?.();
    this.startNext();
  }
  /** The engine goes quiet without firing `end` (a Safari quirk). */
  dropCurrentSilently() {
    this.queue.shift();
    this.speaking = this.queue.length > 0;
  }
  cancel() {
    this.cancels++;
    const all = this.queue.splice(0);
    this.speaking = false;
    for (const u of all) u.onerror?.({ error: 'canceled' });
  }
  resume() {
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
}
