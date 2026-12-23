// @vitest-environment happy-dom
// The whole update path on an open page: service worker registration, a controller change to a
// worker of another build, the build-id answer, and the banner in the shell (audit A-12).
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/app/App';
import { createDemoServices } from '../../../src/app/demo';
import { startServiceWorker } from '../../../src/app/pwa';

vi.mock('../../../src/features/conversation', async () => ({
  ConversationScreen: (await import('./probeScreens')).probe('conversation'),
}));
vi.mock('../../../src/features/text', async () => ({ TextScreen: (await import('./probeScreens')).probe('text') }));
vi.mock('../../../src/features/history', async () => ({
  HistoryScreen: (await import('./probeScreens')).probe('history'),
}));
vi.mock('../../../src/features/settings', async () => ({
  SettingsScreen: (await import('./probeScreens')).probe('settings'),
}));
vi.mock('../../../src/core/container', () => ({
  createAppServices: () => {
    throw new Error('no real services in unit tests');
  },
}));

afterEach(cleanup);

describe('update notice on a page that is never reloaded', () => {
  it('appears when a worker of a newer build takes control of the open page', async () => {
    const container = Object.assign(new EventTarget(), {
      controller: {} as ServiceWorker, // the page was already controlled by the old build's worker
      register: vi.fn(async () => ({ update: vi.fn(async () => undefined) })),
    });
    const askBuildId = vi.fn(async () => 'new-build');
    startServiceWorker({
      enabled: true,
      container: container as unknown as ServiceWorkerContainer,
      buildId: 'old-build',
      askBuildId,
    });
    render(<App services={{ ...createDemoServices(), demo: false }} search="" storage={window.sessionStorage} />);
    expect(screen.queryByText('A new version is ready.')).toBeNull();

    await act(async () => {
      container.controller = {} as ServiceWorker;
      container.dispatchEvent(new Event('controllerchange'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(askBuildId).toHaveBeenCalledTimes(1);
    expect(screen.getByText('A new version is ready.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });
});
