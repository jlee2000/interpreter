/**
 * The one AudioContext of the page, shared by capture (MicSource) and playback (PcmPlayer).
 *
 * iPhone Safari lets a context start only inside a tap, and lets the first sound play only
 * from a tap. Whichever of `mic.start()` or `player.unlock()` runs first creates the context;
 * both call `ensure()` synchronously inside the tap, which also calls `resume()` when the
 * context is `suspended` or (iOS) `interrupted`. The context is never closed and its sample
 * rate is never assumed: iPhones run at 44.1 or 48 kHz and the resampler reads `sampleRate`.
 */

export interface AudioContextHost {
  /** The context, once created. */
  readonly context: AudioContext | null;
  /**
   * Create the context if there is none (or it was closed) and, if it is not running, call
   * `resume()` on it at once. Synchronous so it can run inside a tap handler.
   * Returns null when the browser has no AudioContext at all.
   */
  ensure(): AudioContext | null;
  /**
   * Resume if needed. Resolves when the context runs or resuming failed. Never rejects.
   * Calls made while one is pending share it, unless `force` asks for a fresh `resume()`
   * (a promise iOS left pending must not block every later attempt).
   */
  resume(options?: { force?: boolean }): Promise<void>;
}

type ContextConstructor = new (options?: AudioContextOptions) => AudioContext;

function defaultFactory(): AudioContext | null {
  const scope = globalThis as unknown as { AudioContext?: ContextConstructor; webkitAudioContext?: ContextConstructor };
  const Constructor = scope.AudioContext ?? scope.webkitAudioContext;
  if (!Constructor) return null;
  // No sampleRate option: the hardware rate is used and read back from `sampleRate`.
  return new Constructor({ latencyHint: 'interactive' });
}

/** True when the context needs `resume()`: `suspended`, or `interrupted` on iOS. */
export function needsResume(context: AudioContext): boolean {
  return context.state === 'suspended' || context.state === 'interrupted';
}

export function createAudioContextHost(factory: () => AudioContext | null = defaultFactory): AudioContextHost {
  let context: AudioContext | null = null;
  let pending: Promise<void> | null = null;

  const resumeNow = (target: AudioContext, force: boolean): Promise<void> => {
    if (!needsResume(target)) return Promise.resolve();
    if (pending && !force) return pending;
    let resumed: Promise<void>;
    try {
      resumed = Promise.resolve(target.resume());
    } catch {
      resumed = Promise.resolve();
    }
    const settled: Promise<void> = resumed.then(
      () => undefined,
      () => undefined,
    );
    const mine: Promise<void> = settled.finally(() => {
      if (pending === mine) pending = null;
    });
    pending = mine;
    return mine;
  };

  return {
    get context() {
      return context;
    },
    ensure() {
      if (!context || context.state === 'closed') {
        pending = null;
        try {
          context = factory();
        } catch (error) {
          console.warn('AudioContext could not be created:', error instanceof Error ? error.name : 'unknown');
          context = null;
        }
      }
      // Inside a tap: always a fresh resume(), whatever an earlier attempt is still doing.
      if (context) void resumeNow(context, true);
      return context;
    },
    resume(options) {
      return context ? resumeNow(context, options?.force === true) : Promise.resolve();
    },
  };
}

let shared: AudioContextHost | null = null;

/** The page-wide host used by `createMicSource()` and `createPcmPlayer()` by default. */
export function sharedAudioContextHost(): AudioContextHost {
  shared ??= createAudioContextHost();
  return shared;
}
