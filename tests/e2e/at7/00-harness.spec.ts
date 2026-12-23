import { expect, test, type Page } from '@playwright/test';
import { launchApp } from '../lib/app';
import { audioFixture, buildMicAudio, type BuiltAudio } from '../lib/audio';
import { probeState } from '../lib/page-probes';
import { log } from '../lib/secrets';

/**
 * The harness itself, checked without the app and without the API: the fake microphone plays the
 * built WAV once, from the moment capture opens, and again from the start for a new capture; and
 * speech synthesis is a silent fake. If this file fails, the other AT-7 results say nothing about
 * the app. It checks whichever microphone mode is active (lib/mic.ts).
 */

const PROBE_PAGE = 'http://127.0.0.1:9/e2e-probe.html'; // never contacted: served by page.route

/** A loopback page is a secure context, so getUserMedia works there. */
async function openProbePage(page: Page): Promise<void> {
  await page.route(PROBE_PAGE, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>probe</title><button type="button">tap</button>',
    }),
  );
  await page.goto(PROBE_PAGE);
  // A real click gives the page user activation, which AudioContext needs, as on the phone.
  await page.getByRole('button', { name: 'tap' }).click();
}

interface Levels {
  /** [seconds since getUserMedia resolved, RMS of the last 1024 samples] */
  marks: Array<[number, number]>;
}

/**
 * Capture with the constraints the app asks for, through the page's `getUserMedia` (the in-page
 * device in `page` mode, Chromium's in `chromium` mode), and record the level every 20 ms.
 */
function captureLevels(page: Page, seconds: number): Promise<Levels> {
  return page.evaluate(async (duration) => {
    const stream = await Promise.race([
      navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } }),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error('getUserMedia did not resolve within 10 s: this browser cannot capture audio here')),
          10_000,
        ),
      ),
    ]);
    const opened = performance.now();
    const context = new AudioContext();
    await context.resume();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    const sink = context.createGain();
    sink.gain.value = 0;
    source.connect(analyser);
    analyser.connect(sink);
    sink.connect(context.destination);
    const data = new Float32Array(analyser.fftSize);
    const marks: Array<[number, number]> = [];
    await new Promise<void>((done) => {
      const tick = () => {
        analyser.getFloatTimeDomainData(data);
        let sum = 0;
        for (const value of data) sum += value * value;
        marks.push([(performance.now() - opened) / 1000, Math.sqrt(sum / data.length)]);
        if (performance.now() - opened < duration * 1000) setTimeout(tick, 20);
        else done();
      };
      tick();
    });
    for (const track of stream.getTracks()) track.stop();
    await context.close();
    return { marks };
  }, seconds);
}

const LOUD = 0.01; // -40 dBFS; the fixtures' speech is levelled to -20 dBFS

function summarise(levels: Levels) {
  const loud = levels.marks.filter(([, rms]) => rms > LOUD);
  return {
    onsetSec: loud[0]?.[0] ?? null,
    lastLoudSec: loud.at(-1)?.[0] ?? null,
    peakRms: Math.max(0, ...levels.marks.map(([, rms]) => rms)),
    loudAfter: (sec: number) => loud.filter(([t]) => t > sec).length,
  };
}

/** 1 s of silence, one short utterance, 1 s of silence. */
function probeAudio(sampleRate: 16_000 | 48_000): BuiltAudio {
  return buildMicAudio('harness-probe', [{ silence: 1 }, { fixture: 'ja-question' }, { silence: 1 }], { sampleRate });
}

for (const sampleRate of [16_000, 48_000] as const) {
  test(`harness: the fake microphone plays a ${sampleRate / 1000} kHz mono WAV once from the start of each capture`, async ({
    playwright,
  }, testInfo) => {
    test.setTimeout(60_000);
    const audio = probeAudio(sampleRate);
    const speech = audio.segments[0];
    if (!speech) throw new Error('probe audio has no speech');
    const app = await launchApp(playwright, testInfo, { mic: audio, key: 'none' });
    try {
      await openProbePage(app.page);
      // Long enough to see a second play-through if the file looped.
      const first = summarise(await captureLevels(app.page, audio.durationSec * 2 + 1));
      // A new capture after the first was stopped.
      const second = summarise(await captureLevels(app.page, audio.durationSec + 1));

      log(
        `harness (${app.micMode} mode, ${sampleRate} Hz): file ${audio.durationSec.toFixed(2)} s, speech ` +
          `${speech.startSec.toFixed(2)}-${speech.endSec.toFixed(2)} s; capture 1: onset ${first.onsetSec?.toFixed(2)} s, ` +
          `last loud ${first.lastLoudSec?.toFixed(2)} s, peak RMS ${first.peakRms.toFixed(3)}, loud marks after the end ` +
          `${first.loudAfter(audio.durationSec + 0.3)}; capture 2: onset ${second.onsetSec?.toFixed(2)} s, ` +
          `last loud ${second.lastLoudSec?.toFixed(2)} s`,
      );

      expect(first.onsetSec, 'speech is heard from the fake microphone').not.toBeNull();
      expect(Math.abs((first.onsetSec ?? 0) - speech.startSec), 'speech starts where the file puts it').toBeLessThan(0.3);
      expect(Math.abs((first.lastLoudSec ?? 0) - speech.endSec), 'speech ends where the file puts it').toBeLessThan(0.3);
      expect(first.loudAfter(audio.durationSec + 0.3), '%noloop: nothing after the end of the file').toBe(0);
      expect(second.onsetSec, 'a new capture starts the file again').not.toBeNull();
      expect(Math.abs((second.onsetSec ?? 0) - speech.startSec), 'a new capture starts the file from its beginning').toBeLessThan(0.3);

      const { captures } = await probeState(app.page);
      expect(captures.map((capture) => capture.openedAt !== null && capture.stoppedAt !== null)).toEqual([true, true]);
    } finally {
      await app.close();
    }
  });
}

test('harness: speech synthesis is a silent fake that records what was asked', async ({ playwright }, testInfo) => {
  const app = await launchApp(playwright, testInfo, { key: 'none' });
  try {
    await openProbePage(app.page);
    const result = await app.page.evaluate(async () => {
      const voices = speechSynthesis.getVoices().map((voice) => voice.lang);
      const events: string[] = [];
      const english = new SpeechSynthesisUtterance('Hello there');
      english.lang = 'en-US';
      const japanese = new SpeechSynthesisUtterance('こんにちは');
      const voice = speechSynthesis.getVoices().find((candidate) => candidate.lang === 'ja-JP');
      if (voice) japanese.voice = voice;
      japanese.lang = 'ja-JP';
      await new Promise<void>((done) => {
        english.onstart = () => events.push('start 1');
        english.addEventListener('end', () => events.push('end 1'));
        japanese.addEventListener('start', () => events.push('start 2'));
        japanese.onend = () => {
          events.push('end 2');
          done();
        };
        speechSynthesis.speak(english);
        speechSynthesis.speak(japanese);
      });
      return { voices, events, speaking: speechSynthesis.speaking };
    });
    expect(result.voices).toEqual(expect.arrayContaining(['en-US', 'ja-JP']));
    expect(result.events).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
    expect(result.speaking).toBe(false);
    const { speech } = await probeState(app.page);
    expect(speech.map((entry) => [entry.text, entry.lang, entry.voiceLang, entry.outcome])).toEqual([
      ['Hello there', 'en-US', null, 'spoken'],
      ['こんにちは', 'ja-JP', 'ja-JP', 'spoken'],
    ]);
  } finally {
    await app.close();
  }
});

test('harness: the audio fixtures named by the AT-7 flows exist with one segment each', () => {
  for (const id of ['ja-question', 'en-question', 'ja-plans', 'en-plans', 'ja-small-talk', 'en-greeting', 'ja-thanks', 'en-polite']) {
    expect(audioFixture(id).segments, id).toHaveLength(1);
  }
});
