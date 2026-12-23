import { readFileSync } from 'node:fs';
import type { BrowserContext } from '@playwright/test';
import { wavSamples } from '../../lib/at';
import type { BuiltAudio } from './audio';
import type { MicSamples } from './page-probes';

/**
 * Where the fake microphone's sound comes from.
 *
 * - `page` (default): an in-page fake capture device (page-probes.ts) plays the built WAV.
 *   On the machine this suite was written on (macOS 27, Playwright 1.66, Chromium build 1260),
 *   Chromium's own audio capture never delivers a stream: `getUserMedia({ audio })` stays
 *   pending with `--use-fake-device-for-media-stream`, with or without
 *   `--use-file-for-fake-audio-capture`, with every combination of echo cancellation, noise
 *   suppression and gain control, with the processing moved out of the audio service, and with
 *   the audio-service sandbox off, while video capture and audio output work. The browser
 *   process reports the stream as started; the audio service's input never answers.
 * - `chromium` (`E2E_MIC=chromium`): Chromium's own fake device plays the file
 *   (`--use-file-for-fake-audio-capture=<file>%noloop`), for machines where that works.
 *
 * Both modes keep `--use-fake-device-for-media-stream`, so the real microphone is never opened,
 * and both start the file when capture opens and play it once.
 */
export type MicMode = 'page' | 'chromium';

export function micMode(): MicMode {
  return process.env.E2E_MIC === 'chromium' ? 'chromium' : 'page';
}

export const MIC_BINDING = '__e2eMicSamples';

export function micArgs(mode: MicMode, audio: BuiltAudio): string[] {
  const args = ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'];
  if (mode === 'chromium') args.push(`--use-file-for-fake-audio-capture=${audio.path}%noloop`);
  return args;
}

/** In `page` mode, hand the file's samples to the page on request. */
export async function installMic(context: BrowserContext, mode: MicMode, audio: BuiltAudio): Promise<string | null> {
  if (mode !== 'page') return null;
  let payload: MicSamples | null = null;
  await context.exposeBinding(MIC_BINDING, () => {
    if (!payload) {
      const samples = wavSamples(new Uint8Array(readFileSync(audio.path)));
      payload = {
        sampleRate: audio.sampleRate,
        pcm16: Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength).toString('base64'),
      };
    }
    return payload;
  });
  return MIC_BINDING;
}
