/**
 * AudioWorklet processor for microphone capture. Plain JavaScript on purpose: Vite copies it
 * into dist/assets with a content hash via `new URL('./capture.worklet.js', import.meta.url)`
 * in mic.ts, so it is served from the app's own origin under the /interpreter/ base path,
 * with no CDN and no blob: URL.
 *
 * It mixes its input down to mono and posts batches of `batchSize` float samples at the
 * context's own rate to the main thread, transferring each buffer. Resampling to 16 kHz
 * happens on the main thread (src/audio/resampler.ts), where it is unit-tested.
 * Posting the message 'stop' ends the processor.
 */
class MicCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const requested = options && options.processorOptions && options.processorOptions.batchSize;
    this.batchSize = typeof requested === 'number' && requested > 0 ? Math.floor(requested) : 1024;
    this.buffer = new Float32Array(this.batchSize);
    this.filled = 0;
    this.active = true;
    this.port.onmessage = (event) => {
      if (event.data === 'stop') this.active = false;
    };
  }

  process(inputs) {
    if (!this.active) return false;
    const input = inputs[0];
    if (!input || input.length === 0 || !input[0]) return true;
    const channels = input.length;
    const frames = input[0].length;
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) sum += input[c][i];
      this.buffer[this.filled++] = sum / channels;
      if (this.filled === this.batchSize) {
        this.port.postMessage(this.buffer, [this.buffer.buffer]);
        this.buffer = new Float32Array(this.batchSize);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('mic-capture', MicCaptureProcessor);
