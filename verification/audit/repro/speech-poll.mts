import { createSpeechOutputImpl } from '../../../src/audio/speech';
import { createHalfDuplexGateImpl } from '../../../src/audio/gate';

// A synth whose `speaking` flag reads false while an utterance is audibly playing
// (the engine-state bug the poll guard exists for), with a 5-second utterance.
let cancels = 0;
let audibleUntil = 0;
const fakeSynth: any = {
  speaking: false, pending: false, paused: false,
  getVoices: () => [{ lang: 'en-US', localService: true, default: true, name: 'x', voiceURI: 'x' }],
  addEventListener() {},
  speak(u: any) { audibleUntil = Date.now() + 5000; setTimeout(() => u.onstart?.(), 50); setTimeout(() => u.onend?.(), 5000); },
  cancel() { cancels++; audibleUntil = 0; },
  resume() {},
};
const speech = createSpeechOutputImpl({ synth: fakeSynth, createUtterance: (text) => ({ text } as any) });
const gate = createHalfDuplexGateImpl({ tailMs: 500 });
speech.onSpeakingChange((on) => gate.setPlaying('speech', on));
const t0 = Date.now();
void speech.speak('This sentence takes five seconds to say out loud.', 'en-US');
await new Promise((r) => setTimeout(r, 1500));
console.log(`at ${Date.now() - t0} ms: sound still playing=${Date.now() < audibleUntil}, speech.speaking=${speech.speaking}, gate.blocked=${gate.blocked}, cancel() calls=${cancels}`);
process.exit(0);
