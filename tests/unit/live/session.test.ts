import { describe, expect, it } from 'vitest';
import { ManualClock } from '../../../src/live/clock';
import { int16ToBase64 } from '../../../src/live/pcm';
import { openLiveSession, type LiveSessionEvent, type SocketConstructor } from '../../../src/live/session';
import { FAKE_KEY, FakeServer, flushMicrotasks } from './fakes';

function setup() {
  const clock = new ManualClock();
  const server = new FakeServer(clock);
  server.onSetup = null; // tests answer the setup themselves
  const traces: unknown[] = [];
  const session = openLiveSession({
    apiKey: FAKE_KEY,
    model: 'gemini-4-live-translate',
    apiVersion: 'v1beta',
    targetLanguage: 'ja',
    WebSocketImpl: server.Impl,
    trace: (message) => traces.push(message),
  });
  const events: LiveSessionEvent[] = [];
  session.onEvent((event) => events.push(event));
  clock.advance(0); // the fake server accepts on the next tick
  const socket = server.sockets[0];
  if (!socket) throw new Error('no socket');
  return { clock, server, session, socket, events, traces };
}

describe('Live session', () => {
  it('connects to the documented URL and sends the setup message first', () => {
    const { socket } = setup();
    expect(socket.url).toContain('/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=');
    expect(socket.binaryType).toBe('arraybuffer');
    expect(socket.sent).toHaveLength(1);
    expect(JSON.parse(socket.sent[0] ?? '{}')).toEqual({
      setup: {
        model: 'models/gemini-4-live-translate',
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        generationConfig: {
          responseModalities: ['AUDIO'],
          translationConfig: { targetLanguageCode: 'ja', echoTargetLanguage: false },
        },
      },
    });
  });

  it('is ready only after setupComplete, and only then sends frames', () => {
    const { session, socket, events } = setup();
    expect(session.ready).toBe(false);
    expect(session.sendAudio(new Int16Array(1600))).toBe(false);
    socket.setupComplete();
    expect(events).toEqual([{ type: 'opened' }]);
    expect(session.ready).toBe(true);
    expect(session.sendAudio(new Int16Array(1600).fill(7))).toBe(true);
    expect(socket.frames).toHaveLength(1);
    expect(socket.frames[0]?.samples[0]).toBe(7);
  });

  it('decodes string, ArrayBuffer and Blob messages, in arrival order', async () => {
    const { socket, events } = setup();
    socket.setupComplete();
    const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    socket.push(JSON.stringify({ serverContent: { inputTranscription: { text: 'one', languageCode: 'en' } } }));
    socket.push(encode({ serverContent: { inputTranscription: { text: 'two', languageCode: 'en' } } }).buffer);
    socket.push(new Blob([encode({ serverContent: { inputTranscription: { text: 'three', languageCode: 'en' } } })]));
    socket.push(JSON.stringify({ serverContent: { outputTranscription: { text: 'four', languageCode: 'ja' } } }));
    await flushMicrotasks(20);
    expect(events.slice(1)).toEqual([
      { type: 'input', text: 'one', languageCode: 'en' },
      { type: 'input', text: 'two', languageCode: 'en' },
      { type: 'input', text: 'three', languageCode: 'en' },
      { type: 'output', text: 'four', languageCode: 'ja' },
    ]);
  });

  it('turns inline audio into samples and reports goAway', () => {
    const { socket, events } = setup();
    socket.setupComplete();
    socket.push({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: int16ToBase64(new Int16Array([1, 2, 3])) } }] },
      },
    });
    socket.push({ goAway: { timeLeft: '50s' } });
    socket.push({ serverContent: { outputTranscription: { languageCode: 'ja' } } }); // no text: nothing
    expect(events[1]).toMatchObject({ type: 'audio' });
    expect([...((events[1] as { samples: Int16Array }).samples ?? [])]).toEqual([1, 2, 3]);
    expect(events[2]).toEqual({ type: 'goAway', timeLeftMs: 50000 });
    expect(events).toHaveLength(3);
  });

  it('reports a close before setup, and a requested close', () => {
    const first = setup();
    first.socket.drop(1007, 'API key not valid. Please pass a valid API key.');
    expect(first.events).toEqual([
      { type: 'closed', code: 1007, reason: 'API key not valid. Please pass a valid API key.', beforeSetup: true, requested: false },
    ]);
    const second = setup();
    second.socket.setupComplete();
    second.session.close();
    expect(second.socket.clientClose).toEqual({ code: 1000, reason: '' });
    expect(second.events[1]).toMatchObject({ type: 'closed', code: 1000, beforeSetup: false, requested: true });
    expect(second.session.ready).toBe(false);
  });

  it('kill() drops the socket abruptly: terminate when available, otherwise a local 1006', () => {
    const standard = setup();
    standard.socket.setupComplete();
    standard.session.kill();
    expect(standard.events[1]).toEqual({ type: 'closed', code: 1006, reason: '', beforeSetup: false, requested: false });

    const withTerminate = setup();
    let terminated = false;
    Object.assign(withTerminate.socket, {
      terminate: () => {
        terminated = true;
        withTerminate.socket.drop(1006);
      },
    });
    withTerminate.socket.setupComplete();
    withTerminate.session.kill();
    expect(terminated).toBe(true);
    expect(withTerminate.events[1]).toMatchObject({ type: 'closed', code: 1006 });
  });

  it('never lets the key reach an event, a trace or an error', async () => {
    const { socket, events, traces } = setup();
    socket.setupComplete();
    socket.drop(1008, `rejected ${FAKE_KEY} at wss://x/y?key=${FAKE_KEY}`);
    const Throwing = class {
      constructor(url: string) {
        throw new SyntaxError(`Failed to construct 'WebSocket': The URL '${url}' is invalid.`);
      }
    } as unknown as SocketConstructor;
    const broken = openLiveSession({
      apiKey: FAKE_KEY,
      model: 'm',
      apiVersion: 'v1beta',
      targetLanguage: 'en',
      WebSocketImpl: Throwing,
    });
    const brokenEvents: LiveSessionEvent[] = [];
    broken.onEvent((event) => brokenEvents.push(event));
    await flushMicrotasks();
    expect(brokenEvents[0]).toMatchObject({ type: 'closed', code: 1006, beforeSetup: true });
    const everything = JSON.stringify([events, traces, brokenEvents]);
    expect(everything).not.toContain(FAKE_KEY);
    expect(everything).toContain('[key]');
  });
});
