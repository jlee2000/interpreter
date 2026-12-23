import type { PcmPlayer } from '../contracts';
import { needsResume, sharedAudioContextHost, type AudioContextHost } from './context';
import { createEmitter } from './emitter';
import { pcm16ToFloat } from './resampler';

/**
 * Plays 24 kHz mono PCM16 chunks (Live API output) back to back on the shared AudioContext.
 * Each chunk becomes an AudioBuffer at 24 kHz (the context resamples to its own rate) and is
 * scheduled on the context clock right after the previous one, so there are no gaps or
 * overlaps; after an underrun the next chunk starts `leadSec` ahead of the clock.
 *
 * `playing` is true from the first enqueue until the last scheduled source has ended. The
 * half-duplex gate depends on it, so a wall-clock watchdog ends it (with a flush) if the
 * context clock stops, for example a context left suspended outside a tap on iOS.
 */

export const PLAYER_SAMPLE_RATE = 24000;

export interface PcmPlayerOptions {
  host?: AudioContextHost;
  /** Scheduling lead after an underrun. Default 0.06 s. */
  leadSec?: number;
  /** Extra wall-clock time before the watchdog ends a stalled `playing`. Default 1500 ms. */
  watchdogMarginMs?: number;
}

export function createPcmPlayerImpl(options: PcmPlayerOptions = {}): PcmPlayer {
  const host = options.host ?? sharedAudioContextHost();
  const leadSec = options.leadSec ?? 0.06;
  const watchdogMarginMs = options.watchdogMarginMs ?? 1500;
  const changes = createEmitter<boolean>();
  const active = new Set<AudioBufferSourceNode>();
  let nextTime = 0;
  let playing = false;
  let closed = false;
  let watchdog: ReturnType<typeof setTimeout> | null = null;

  const setPlaying = (on: boolean) => {
    if (on === playing) return;
    playing = on;
    changes.emit(on);
  };

  const clearWatchdog = () => {
    if (watchdog !== null) clearTimeout(watchdog);
    watchdog = null;
  };

  const flush = () => {
    clearWatchdog();
    for (const source of active) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
      try {
        source.disconnect();
      } catch {
        // Not connected.
      }
    }
    active.clear();
    nextTime = 0;
    setPlaying(false);
  };

  const armWatchdog = (context: AudioContext) => {
    clearWatchdog();
    const remainingMs = Math.max(0, (nextTime - context.currentTime) * 1000);
    watchdog = setTimeout(() => {
      watchdog = null;
      if (active.size > 0) {
        console.warn('Audio playback stalled; stopping it.');
        flush();
      }
    }, remainingMs + watchdogMarginMs);
  };

  return {
    unlock() {
      const context = host.ensure();
      if (!context) return Promise.resolve();
      try {
        // iOS: the first sound must start inside a tap. One silent sample is enough.
        const buffer = context.createBuffer(1, 1, PLAYER_SAMPLE_RATE);
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        source.start(0);
      } catch (error) {
        console.warn('Audio unlock failed:', error instanceof Error ? error.name : 'unknown');
      }
      return host.resume();
    },
    enqueue(chunk) {
      if (closed || chunk.length === 0) return;
      const context = host.context ?? host.ensure();
      if (!context) return;
      if (needsResume(context)) void host.resume();
      let source: AudioBufferSourceNode;
      try {
        const buffer = context.createBuffer(1, chunk.length, PLAYER_SAMPLE_RATE);
        buffer.getChannelData(0).set(pcm16ToFloat(chunk));
        source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        const earliest = context.currentTime + leadSec;
        const when = nextTime < context.currentTime + 0.005 ? earliest : nextTime;
        source.start(when);
        nextTime = when + chunk.length / PLAYER_SAMPLE_RATE;
      } catch (error) {
        console.warn('Audio chunk could not be played:', error instanceof Error ? error.name : 'unknown');
        return;
      }
      active.add(source);
      source.onended = () => {
        active.delete(source);
        try {
          source.disconnect();
        } catch {
          // Not connected.
        }
        if (active.size === 0) {
          clearWatchdog();
          setPlaying(false);
        }
      };
      setPlaying(true);
      armWatchdog(context);
    },
    flush,
    get playing() {
      return playing;
    },
    onPlayingChange(listener) {
      return changes.on(listener);
    },
    close() {
      // The context is shared with the microphone and lives as long as the page: never closed here.
      flush();
      closed = true;
      changes.clear();
    },
  };
}
