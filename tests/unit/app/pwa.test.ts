import { describe, expect, it, vi } from 'vitest';
import { askWorkerBuildId, watchServiceWorker } from '../../../src/app/pwa';
import { BUILD_ID_REPLY, BUILD_ID_REQUEST, isStalePage } from '../../../src/app/sw/strategy';

const PAGE_BUILD = '20270115T103000Z-aaaaaaa';
const NEXT_BUILD = '20270116T090000Z-bbbbbbb';

/** A fake ServiceWorkerContainer, document and window built on EventTarget. */
function fakes(options: {
  controlled: boolean;
  readyState?: DocumentReadyState;
  fail?: boolean;
  /** What the controlling worker answers when asked for its build id. */
  workerBuild?: string | null;
}) {
  const update = vi.fn(async () => undefined);
  const registration = { update };
  const container = Object.assign(new EventTarget(), {
    controller: options.controlled ? ({ scriptURL: '/interpreter/sw.js' } as unknown as ServiceWorker) : null,
    register: vi.fn(async () => {
      if (options.fail) throw new Error('blocked');
      return registration;
    }),
  });
  const doc = Object.assign(new EventTarget(), {
    readyState: options.readyState ?? 'complete',
    visibilityState: 'visible' as DocumentVisibilityState,
  });
  const win = new EventTarget();
  const onUpdateReady = vi.fn();
  let workerBuild: string | null = options.workerBuild === undefined ? PAGE_BUILD : options.workerBuild;
  const askBuildId = vi.fn(async () => workerBuild);
  const dispose = watchServiceWorker(container as unknown as ServiceWorkerContainer, {
    scriptUrl: '/interpreter/sw.js',
    scope: '/interpreter/',
    doc: doc as unknown as Document,
    win: win as unknown as Window,
    buildId: PAGE_BUILD,
    onUpdateReady,
    askBuildId,
  });
  /** A new worker takes control, as `clients.claim()` does after it activates. */
  const takeControl = async (build: string | null) => {
    workerBuild = build;
    container.controller = { scriptURL: '/interpreter/sw.js' } as unknown as ServiceWorker;
    container.dispatchEvent(new Event('controllerchange'));
    await flush();
  };
  return { container, doc, win, update, onUpdateReady, askBuildId, dispose, takeControl };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('service worker registration', () => {
  it('registers with the base scope and no HTTP caching of the worker, then checks for an update', async () => {
    const { container, update } = fakes({ controlled: false });
    await flush();
    expect(container.register).toHaveBeenCalledWith('/interpreter/sw.js', {
      scope: '/interpreter/',
      updateViaCache: 'none',
    });
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('waits for the load event when the page is still loading', async () => {
    const { container, win } = fakes({ controlled: false, readyState: 'loading' });
    await flush();
    expect(container.register).not.toHaveBeenCalled();
    win.dispatchEvent(new Event('load'));
    await flush();
    expect(container.register).toHaveBeenCalledTimes(1);
  });

  it('checks for an update whenever the page becomes visible', async () => {
    const { doc, update } = fakes({ controlled: true });
    await flush();
    update.mockClear();
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(update).not.toHaveBeenCalled();
    doc.visibilityState = 'visible';
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('stops listening after dispose, and survives a failed registration', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { doc, update, onUpdateReady, dispose, takeControl } = fakes({ controlled: true, fail: true });
    await flush();
    expect(warn).toHaveBeenCalledTimes(1);
    dispose();
    await takeControl(NEXT_BUILD);
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(onUpdateReady).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});

describe('the update notice', () => {
  it('appears on an open page that was never reloaded when a worker of a newer build takes control (audit A-12)', async () => {
    const { onUpdateReady, askBuildId, takeControl } = fakes({ controlled: true });
    await flush();
    await takeControl(NEXT_BUILD);
    expect(askBuildId).toHaveBeenCalledTimes(1);
    expect(onUpdateReady).toHaveBeenCalledTimes(1);
  });

  it('does not appear for the first install, whose worker is this page’s own build', async () => {
    const { onUpdateReady, takeControl } = fakes({ controlled: false });
    await flush();
    await takeControl(PAGE_BUILD);
    expect(onUpdateReady).not.toHaveBeenCalled();
    // A later deploy under the same open page does show it.
    await takeControl(NEXT_BUILD);
    expect(onUpdateReady).toHaveBeenCalledTimes(1);
  });

  it('does not appear on the first launch after a deploy: the page already is the new build', async () => {
    // The old worker controls the page, but the page came from the network as the new build;
    // the new worker then installs, activates and claims it.
    const { onUpdateReady, takeControl } = fakes({ controlled: true });
    await flush();
    await takeControl(PAGE_BUILD);
    expect(onUpdateReady).not.toHaveBeenCalled();
  });

  it('falls back to "a page that already had a controller is stale" when the worker does not answer', async () => {
    const controlled = fakes({ controlled: true });
    await controlled.takeControl(null);
    expect(controlled.onUpdateReady).toHaveBeenCalledTimes(1);

    const fresh = fakes({ controlled: false });
    await fresh.takeControl(null);
    expect(fresh.onUpdateReady).not.toHaveBeenCalled();
    await fresh.takeControl(null);
    expect(fresh.onUpdateReady).toHaveBeenCalledTimes(1);
  });

  it('decides staleness from the worker’s build id first', () => {
    expect(isStalePage('a', 'b', false)).toBe(true);
    expect(isStalePage('a', 'a', true)).toBe(false);
    expect(isStalePage('a', null, true)).toBe(true);
    expect(isStalePage('a', null, false)).toBe(false);
  });
});

describe('asking a worker for its build id', () => {
  /** A worker that answers on the transferred port, as src/app/sw/worker.ts does. */
  function answeringWorker(answer: unknown) {
    return {
      postMessage: vi.fn((message: unknown, transfer: MessagePort[]) => {
        expect(message).toEqual({ type: BUILD_ID_REQUEST });
        transfer[0]?.postMessage(answer);
      }),
    } as unknown as ServiceWorker;
  }

  it('resolves with the id from the reply', async () => {
    await expect(askWorkerBuildId(answeringWorker({ type: BUILD_ID_REPLY, buildId: NEXT_BUILD }))).resolves.toBe(
      NEXT_BUILD,
    );
  });

  it('resolves null for a malformed reply, no reply, or a worker that cannot be messaged', async () => {
    await expect(askWorkerBuildId(answeringWorker({ buildId: 42 }))).resolves.toBeNull();
    const silent = { postMessage: vi.fn() } as unknown as ServiceWorker;
    await expect(askWorkerBuildId(silent, 20)).resolves.toBeNull();
    const broken = {
      postMessage: () => {
        throw new Error('gone');
      },
    } as unknown as ServiceWorker;
    await expect(askWorkerBuildId(broken)).resolves.toBeNull();
  });
});
