import { describe, expect, it, vi } from 'vitest';
import { watchServiceWorker } from '../../../src/app/pwa';

/** A fake ServiceWorkerContainer, document and window built on EventTarget. */
function fakes(options: { controlled: boolean; readyState?: DocumentReadyState; fail?: boolean }) {
  const update = vi.fn(async () => undefined);
  const registration = { update };
  const container = Object.assign(new EventTarget(), {
    controller: options.controlled ? {} : null,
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
  const dispose = watchServiceWorker(container as unknown as ServiceWorkerContainer, {
    scriptUrl: '/interpreter/sw.js',
    scope: '/interpreter/',
    doc: doc as unknown as Document,
    win: win as unknown as Window,
    onUpdateReady,
  });
  return { container, doc, win, update, onUpdateReady, dispose };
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

  it('does not report the first install as an update, but reports the next controller change', async () => {
    const { container, onUpdateReady } = fakes({ controlled: false });
    await flush();
    container.dispatchEvent(new Event('controllerchange'));
    expect(onUpdateReady).not.toHaveBeenCalled();
    container.dispatchEvent(new Event('controllerchange'));
    expect(onUpdateReady).toHaveBeenCalledTimes(1);
  });

  it('reports a controller change on a page that was already controlled', async () => {
    const { container, onUpdateReady } = fakes({ controlled: true });
    await flush();
    container.dispatchEvent(new Event('controllerchange'));
    expect(onUpdateReady).toHaveBeenCalledTimes(1);
  });

  it('stops listening after dispose, and survives a failed registration', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { container, doc, update, onUpdateReady, dispose } = fakes({ controlled: true, fail: true });
    await flush();
    expect(warn).toHaveBeenCalledTimes(1);
    dispose();
    container.dispatchEvent(new Event('controllerchange'));
    doc.dispatchEvent(new Event('visibilitychange'));
    expect(onUpdateReady).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
});
