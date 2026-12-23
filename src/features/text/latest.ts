/**
 * Request sequencing: only the newest request may change the screen.
 *
 * Every request takes a ticket. Starting a new request or cancelling aborts the previous one and
 * makes its ticket stale, so a response that arrives late (because the service ignored the abort,
 * or it was already on its way) is dropped instead of overwriting a newer result.
 */
export interface Ticket {
  readonly id: number;
  /** Pass to the service call. Aborted when a newer request starts or the request is cancelled. */
  readonly signal: AbortSignal;
  /** True while this is the newest request and it has not been cancelled. */
  isCurrent(): boolean;
}

export interface LatestOnly {
  start(): Ticket;
  /** Abort the current request and make its ticket stale. */
  cancel(): void;
}

export function createLatestOnly(): LatestOnly {
  let seq = 0;
  let controller: AbortController | null = null;
  return {
    start() {
      controller?.abort();
      seq += 1;
      const id = seq;
      const own = new AbortController();
      controller = own;
      return { id, signal: own.signal, isCurrent: () => id === seq && !own.signal.aborted };
    },
    cancel() {
      controller?.abort();
      controller = null;
      seq += 1;
    },
  };
}
