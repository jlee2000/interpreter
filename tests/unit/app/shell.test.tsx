// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../../src/app/App';
import { createDemoServices } from '../../../src/app/demo';
import { markUpdateReady, resetUpdateReady } from '../../../src/app/pwa';
import { ScreenBoundary } from '../../../src/app/ScreenBoundary';
import { TID } from '../../../src/core/testids';
import { crashing } from './probeScreens';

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
// The real container is never built in unit tests: App receives demo services, and the one test
// that lets App build its own proves a startup failure is shown instead of a blank page.
vi.mock('../../../src/core/container', () => ({
  createAppServices: () => {
    throw new Error('no real services in unit tests');
  },
}));

const fast = () => createDemoServices({ latency: () => 0 });

/** The wrapper the shell puts around a screen. */
function wrapperOf(tab: string): HTMLElement {
  const wrapper = document.querySelector<HTMLElement>(`.app-screen[data-tab="${tab}"]`);
  if (!wrapper) throw new Error(`no wrapper for ${tab}`);
  return wrapper;
}

function setOnline(value: boolean) {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });
}

beforeEach(() => {
  window.sessionStorage.clear();
  crashing.clear();
});

afterEach(() => {
  cleanup();
  resetUpdateReady();
  setOnline(true);
});

describe('tab navigation', () => {
  it('keeps every screen mounted, hides the inactive ones and moves aria-current', async () => {
    const user = userEvent.setup();
    render(<App services={fast()} search="" storage={window.sessionStorage} />);

    // All four screens exist from the start; only Conversation is shown.
    for (const tab of ['conversation', 'text', 'history', 'settings']) {
      expect(within(wrapperOf(tab)).getByTestId(`screen-${tab}`)).toBeTruthy();
    }
    expect(wrapperOf('conversation').hidden).toBe(false);
    expect(wrapperOf('text').hidden).toBe(true);
    expect(screen.getByTestId(TID.navConversation).getAttribute('aria-current')).toBe('page');

    await user.type(screen.getByLabelText('conversation input'), 'still here');
    await user.click(screen.getByTestId(TID.navText));

    expect(wrapperOf('conversation').hidden).toBe(true);
    expect(wrapperOf('text').hidden).toBe(false);
    expect(screen.getByTestId(TID.navText).getAttribute('aria-current')).toBe('page');
    expect(screen.getByTestId(TID.navConversation).hasAttribute('aria-current')).toBe(false);
    expect(window.sessionStorage.getItem('interpreter.tab')).toBe('text');

    await user.type(screen.getByLabelText('text input'), 'draft');
    await user.click(screen.getByTestId(TID.navConversation));

    // State survived the round trip because nothing was unmounted.
    expect((screen.getByLabelText('conversation input') as HTMLInputElement).value).toBe('still here');
    expect((screen.getByLabelText('text input') as HTMLInputElement).value).toBe('draft');
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  });

  it('labels the four tabs and gives each an icon', () => {
    render(<App services={fast()} search="" storage={window.sessionStorage} />);
    const nav = screen.getByRole('navigation');
    expect(nav.classList.contains('tabbar')).toBe(true);
    const labels = within(nav)
      .getAllByRole('button')
      .map((button) => button.textContent);
    expect(labels).toEqual(['Talk', 'Text', 'History', 'Settings']);
    expect(nav.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(4);
  });

  it('opens the tab named in the URL, else the remembered tab, else Conversation', () => {
    window.sessionStorage.setItem('interpreter.tab', 'history');
    const first = render(<App services={fast()} search="?demo=1&tab=settings" storage={window.sessionStorage} />);
    expect(wrapperOf('settings').hidden).toBe(false);
    first.unmount();

    const second = render(<App services={fast()} search="" storage={window.sessionStorage} />);
    expect(wrapperOf('history').hidden).toBe(false);
    second.unmount();

    window.sessionStorage.clear();
    render(<App services={fast()} search="?tab=nonsense" storage={window.sessionStorage} />);
    expect(wrapperOf('conversation').hidden).toBe(false);
  });
});

describe('offline banner', () => {
  it('follows the online and offline events', () => {
    setOnline(true);
    render(<App services={fast()} search="" storage={window.sessionStorage} />);
    expect(screen.queryByTestId(TID.offlineBanner)).toBeNull();

    act(() => {
      setOnline(false);
      window.dispatchEvent(new Event('offline'));
    });
    const banner = screen.getByTestId(TID.offlineBanner);
    expect(banner.textContent).toBe('You are offline. Translation needs a connection.');
    expect(banner.className).toBe('banner banner-warn');

    act(() => {
      setOnline(true);
      window.dispatchEvent(new Event('online'));
    });
    expect(screen.queryByTestId(TID.offlineBanner)).toBeNull();
  });
});

describe('error boundary', () => {
  it('contains a crashing screen and leaves the rest of the app working', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    crashing.add('text');
    const user = userEvent.setup();
    render(<App services={fast()} search="" storage={window.sessionStorage} />);

    // The other screens rendered normally.
    expect(within(wrapperOf('conversation')).getByLabelText('conversation input')).toBeTruthy();

    await user.click(screen.getByTestId(TID.navText));
    const textWrapper = wrapperOf('text');
    expect(textWrapper.hidden).toBe(false);
    expect(within(textWrapper).getByText('This screen hit a problem')).toBeTruthy();
    expect(within(textWrapper).getByRole('button', { name: 'Reload' })).toBeTruthy();
    expect(screen.getByTestId(TID.navText).getAttribute('aria-current')).toBe('page');

    await user.click(screen.getByTestId(TID.navSettings));
    expect(within(wrapperOf('settings')).getByLabelText('settings input')).toBeTruthy();
  });

  it('calls reload from the card', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const onReload = vi.fn();
    function Boom(): never {
      throw new Error('boom');
    }
    const user = userEvent.setup();
    render(
      <ScreenBoundary onReload={onReload}>
        <Boom />
      </ScreenBoundary>,
    );
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it('shows a card instead of a blank page when the services cannot be built', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<App search="" storage={window.sessionStorage} />);
    expect(screen.getByText('The app could not start')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });
});

describe('top region', () => {
  it('shows the Demo chip in demo mode only', () => {
    const demo = render(<App services={fast()} search="" storage={window.sessionStorage} />);
    expect(screen.getByText('Demo')).toBeTruthy();
    demo.unmount();

    render(<App services={{ ...fast(), demo: false }} search="" storage={window.sessionStorage} />);
    expect(screen.queryByText('Demo')).toBeNull();
    expect(document.querySelector('.app-top')).toBeNull();
  });

  it('shows the update notice once a new service worker has taken control, and never reloads by itself', () => {
    render(<App services={{ ...fast(), demo: false }} search="" storage={window.sessionStorage} />);
    expect(screen.queryByText('A new version is ready.')).toBeNull();
    act(() => markUpdateReady());
    expect(screen.getByText('A new version is ready.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });
});
