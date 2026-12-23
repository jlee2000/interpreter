// @vitest-environment happy-dom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIC_ERROR_TEXT } from '../../../src/core/messages';
import { NavigationProvider } from '../../../src/core/navigation';
import { ServicesProvider } from '../../../src/core/services';
import { TID } from '../../../src/core/testids';
import { ConversationScreen } from '../../../src/features/conversation';
import { createFakeServices, settle, type FakeServicesOptions } from './fakes';

function renderScreen(options: FakeServicesOptions = {}) {
  const fake = createFakeServices(options);
  const go = vi.fn();
  const user = userEvent.setup();
  render(
    <ServicesProvider services={fake.services}>
      <NavigationProvider value={{ tab: 'conversation', go }}>
        <ConversationScreen />
      </NavigationProvider>
    </ServicesProvider>,
  );
  return { fake, go, user };
}

const byId = (id: string) => screen.getByTestId(id);
const queryId = (id: string) => screen.queryByTestId(id);

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
});

describe('ConversationScreen', () => {
  it('renders the screen root, the empty state and an idle start control', () => {
    renderScreen();
    const root = byId(TID.screenConversation);
    expect(root.tagName).toBe('SECTION');
    expect(root.classList.contains('screen')).toBe(true);
    expect(byId(TID.convRows).getAttribute('aria-live')).toBe('polite');
    expect(byId(TID.convRows).textContent).toContain('Two-way');
    expect(byId(TID.convRows).textContent).toContain('Listen');
    expect(byId(TID.convStart).getAttribute('aria-pressed')).toBe('false');
    expect(byId(TID.convStart).textContent).toContain('Start');
    expect(byId(TID.convStatus).textContent).toBe('Idle');
    expect(byId(TID.convShow)).toHaveProperty('disabled', true);
    expect(queryId(TID.convClear)).toBeNull();
    for (const button of screen.getAllByRole('button')) expect(button.getAttribute('type')).toBe('button');
  });

  it('start and stop toggle aria-pressed, the label and the status text', async () => {
    const { fake, user } = renderScreen();
    await user.click(byId(TID.convStart));
    expect(fake.createEngine).toHaveBeenCalledTimes(1);
    expect(fake.engine(0).count('start')).toBe(1);
    expect(byId(TID.convStart).getAttribute('aria-pressed')).toBe('true');
    expect(byId(TID.convStart).textContent).toContain('Stop');

    act(() => fake.engine(0).status('speaking'));
    expect(byId(TID.convStatus).textContent).toBe('Speaking');
    act(() => fake.engine(0).status('reconnecting'));
    expect(byId(TID.convStatus).textContent).toBe('Reconnecting');

    await user.click(byId(TID.convStart));
    expect(fake.engine(0).count('stop')).toBe(1);
    expect(byId(TID.convStart).getAttribute('aria-pressed')).toBe('false');
    expect(byId(TID.convStart).textContent).toContain('Start');
    expect(byId(TID.convStatus).textContent).toBe('Idle');
  });

  it('renders rows with their languages, direction label and final state', async () => {
    const { fake, user } = renderScreen();
    await user.click(byId(TID.convStart));
    act(() => {
      fake.engine(0).row({ original: 'Where is the station?', translation: '駅はどこですか', final: true });
      fake.engine(0).row({
        sourceLanguage: 'ja',
        targetLanguage: 'en',
        original: 'あちらです',
        translation: 'It is over there',
        final: false,
      });
    });

    const rows = screen.getAllByTestId(TID.convRow);
    expect(rows).toHaveLength(2);
    const [first, second] = rows as [HTMLElement, HTMLElement];
    expect(first.dataset).toMatchObject({ source: 'en', target: 'ja', final: 'true' });
    expect(second.dataset).toMatchObject({ source: 'ja', target: 'en', final: 'false' });
    expect(first.textContent).toContain('EN → JA');
    expect(second.textContent).toContain('JA → EN');
    expect(first.className).not.toBe(second.className);

    const original = within(first).getByTestId(TID.convRowOriginal);
    const translation = within(first).getByTestId(TID.convRowTranslation);
    expect(original.textContent).toBe('Where is the station?');
    expect(original.getAttribute('lang')).toBe('en');
    expect(translation.textContent).toBe('駅はどこですか');
    expect(translation.getAttribute('lang')).toBe('ja');
    expect(within(second).getByTestId(TID.convRowOriginal).getAttribute('lang')).toBe('ja');
  });

  it('shows the reading under the partner-language line when readings are on', async () => {
    const { fake, user } = renderScreen({ settings: { showReadings: true } });
    await user.click(byId(TID.convStart));
    act(() => {
      fake.engine(0).row({ original: 'Thanks', translation: 'ありがとう' });
      fake.engine(0).row({ sourceLanguage: 'ja', targetLanguage: 'en', original: 'はい', translation: 'Yes' });
    });
    await act(() => settle());

    const [toPartner, toHome] = screen.getAllByTestId(TID.convRow) as [HTMLElement, HTMLElement];
    const readingOut = within(toPartner).getByTestId(TID.convRowReading);
    expect(readingOut.textContent).toBe('romaji(ありがとう)');
    expect(readingOut.previousElementSibling?.getAttribute('data-testid')).toBe(TID.convRowTranslation);
    const readingIn = within(toHome).getByTestId(TID.convRowReading);
    expect(readingIn.textContent).toBe('romaji(はい)');
    expect(readingIn.previousElementSibling?.getAttribute('data-testid')).toBe(TID.convRowOriginal);
  });

  it('shows the fallback banner and the Standard badge after automatic fallback', async () => {
    const { fake, user } = renderScreen({ settings: { engine: 'auto' } });
    expect(byId(TID.convEngineBadge).dataset.engine).toBe('live');
    expect(byId(TID.convEngineBadge).textContent).toContain('Live');
    await user.click(byId(TID.convStart));

    await act(async () => {
      fake.engine(0).fail('live-unavailable', 'Model not available');
      await settle(20);
    });

    const banner = byId(TID.convFallbackBanner);
    expect(banner.textContent).toBe('Live translation is unavailable right now. Using the Standard engine.');
    expect(banner.className).toContain('banner-warn');
    expect(byId(TID.convEngineBadge).dataset.engine).toBe('standard');
    expect(byId(TID.convEngineBadge).textContent).toContain('Standard');
    expect(queryId(TID.convError)).toBeNull();
  });

  it('shows the engine that will be used when stopped', () => {
    renderScreen({ settings: { engine: 'standard' } });
    expect(byId(TID.convEngineBadge).dataset.engine).toBe('standard');
  });

  it('shows an error banner with data-kind and the message', async () => {
    const { fake, user } = renderScreen({ settings: { engine: 'standard' } });
    await user.click(byId(TID.convStart));
    act(() => fake.engine(0).fail('gemini', 'This key has run out of quota.', { geminiError: 'quota' }));

    const banner = byId(TID.convError);
    expect(banner.dataset.kind).toBe('gemini');
    expect(banner.className).toContain('banner-error');
    expect(banner.textContent).toContain('This key has run out of quota.');
    expect(byId(TID.convStart).getAttribute('aria-pressed')).toBe('false');

    await user.click(within(banner).getByRole('button', { name: 'Dismiss error' }));
    expect(queryId(TID.convError)).toBeNull();
  });

  it('explains a refused microphone in plain words', async () => {
    const { fake, user } = renderScreen({ settings: { engine: 'standard' } });
    await user.click(byId(TID.convStart));
    act(() => fake.engine(0).fail('mic', 'Microphone access was refused.', { micError: 'permission-denied' }));
    const banner = byId(TID.convError);
    expect(banner.dataset.kind).toBe('mic');
    expect(banner.textContent).toContain(MIC_ERROR_TEXT['permission-denied']);
    // The short message is the first sentence of the explanation: it is not repeated.
    expect(banner.textContent?.split('Microphone access was refused.')).toHaveLength(2);
  });

  it('shows both the engine message and the explanation when they differ', async () => {
    const { fake, user } = renderScreen({ settings: { engine: 'standard' } });
    await user.click(byId(TID.convStart));
    act(() => fake.engine(0).fail('mic', 'No permission for the microphone.', { micError: 'permission-denied' }));
    const banner = byId(TID.convError);
    expect(banner.textContent).toContain('No permission for the microphone.');
    expect(banner.textContent).toContain(MIC_ERROR_TEXT['permission-denied']);
  });

  it('shows the offline error instead of starting', async () => {
    const { fake, user } = renderScreen();
    const spy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await user.click(byId(TID.convStart));
    spy.mockRestore();
    expect(fake.createEngine).not.toHaveBeenCalled();
    expect(byId(TID.convError).dataset.kind).toBe('gemini');
    expect(byId(TID.convError).dataset.geminiError).toBe('offline');
  });

  it('shows the no-key notice when no key is stored, and no error on Start', async () => {
    const { user, go } = renderScreen({ key: null });
    expect(byId(TID.noKeyNotice)).toBeTruthy();
    await user.click(byId(TID.convStart));
    expect(queryId(TID.convError)).toBeNull();
    expect(byId(TID.convStart).getAttribute('aria-pressed')).toBe('false');
    await user.click(byId(TID.noKeyGoSettings));
    expect(go).toHaveBeenCalledWith('settings');
  });

  it('hides the no-key notice in demo mode', () => {
    renderScreen({ key: null, demo: true });
    expect(queryId(TID.noKeyNotice)).toBeNull();
  });

  it('shows a dismissible notice', async () => {
    const { fake, user } = renderScreen();
    await user.click(byId(TID.convStart));
    act(() => fake.engine(0).emit({ type: 'notice', message: 'Reconnected.' }));
    expect(byId(TID.convNotice).textContent).toContain('Reconnected.');
    await user.click(within(byId(TID.convNotice)).getByRole('button', { name: 'Dismiss notice' }));
    expect(queryId(TID.convNotice)).toBeNull();
  });

  it('shows End turn only while running on the Standard engine', async () => {
    const live = renderScreen({ settings: { engine: 'live' } });
    await live.user.click(byId(TID.convStart));
    expect(queryId(TID.convEndTurn)).toBeNull();
    cleanup();

    const standard = renderScreen({ settings: { engine: 'standard' } });
    expect(queryId(TID.convEndTurn)).toBeNull();
    await standard.user.click(byId(TID.convStart));
    await standard.user.click(byId(TID.convEndTurn));
    expect(standard.fake.engine(0).count('endTurn')).toBe(1);
    await standard.user.click(byId(TID.convStart));
    expect(queryId(TID.convEndTurn)).toBeNull();
  });

  it('opens the Show view with the latest to-partner translation and updates it live', async () => {
    const { fake, user } = renderScreen({ settings: { showReadings: true } });
    await user.click(byId(TID.convStart));
    act(() => {
      fake.engine(0).row({ original: 'One coffee, please', translation: 'コーヒーを一つください' });
      fake.engine(0).row({ sourceLanguage: 'ja', targetLanguage: 'en', original: 'はい', translation: 'Sure' });
    });
    await act(() => settle());
    expect(byId(TID.convShow)).toHaveProperty('disabled', false);

    await user.click(byId(TID.convShow));
    const view = byId(TID.convShowView);
    expect(view.className).toContain('fullscreen');
    const text = byId(TID.convShowText);
    expect(text.textContent).toBe('コーヒーを一つください');
    expect(text.getAttribute('lang')).toBe('ja');
    expect(view.textContent).toContain('romaji(コーヒーを一つください)');
    expect(view.textContent).toContain('One coffee, please');
    expect(document.activeElement).toBe(byId(TID.convShowClose));

    act(() => {
      fake.engine(0).row({ original: 'With milk', translation: 'ミルク入りで', final: false });
    });
    expect(byId(TID.convShowText).textContent).toBe('ミルク入りで');
    expect(fake.engine(0).count('stop')).toBe(0);

    await user.click(byId(TID.convShowClose));
    expect(queryId(TID.convShowView)).toBeNull();
    expect(document.activeElement).toBe(byId(TID.convShow));
  });

  it('shows the latest row by start time, not the last to arrive, and lists rows in that order', async () => {
    const { fake, user } = renderScreen();
    await user.click(byId(TID.convStart));
    act(() => {
      fake.engine(0).row({ id: 'late-start', at: 2000, original: 'Later', translation: 'あとで' });
      // A lagging session delivers a row that began earlier, after the other one.
      fake.engine(0).row({ id: 'early-start', at: 1000, original: 'Earlier', translation: 'さきに' });
    });
    const originals = screen.getAllByTestId(TID.convRowOriginal).map((element) => element.textContent);
    expect(originals).toEqual(['Earlier', 'Later']);

    await user.click(byId(TID.convShow));
    expect(byId(TID.convShowText).textContent).toBe('あとで');
  });

  it('closes the Show view with Escape', async () => {
    const { fake, user } = renderScreen();
    await user.click(byId(TID.convStart));
    act(() => {
      fake.engine(0).row();
    });
    await user.click(byId(TID.convShow));
    await user.keyboard('{Escape}');
    expect(queryId(TID.convShowView)).toBeNull();
  });

  it('disables the mode switch while running and forces to-home in Listen', async () => {
    const { fake, user } = renderScreen({ settings: { speechOutput: true } });
    expect(byId(TID.convModeTwoWay).getAttribute('aria-pressed')).toBe('true');
    expect(byId(TID.convDirectionToPartner).textContent).toBe('EN → JA');
    expect(byId(TID.convDirectionToHome).textContent).toBe('JA → EN');

    await user.click(byId(TID.convModeListen));
    expect(byId(TID.convModeListen).getAttribute('aria-pressed')).toBe('true');
    expect(byId(TID.convModeTwoWay).getAttribute('aria-pressed')).toBe('false');
    expect(queryId(TID.convDirectionAuto)).toBeNull();
    expect(byId(TID.convSpeechToggle).getAttribute('aria-pressed')).toBe('false');

    await user.click(byId(TID.convStart));
    expect(byId(TID.convModeTwoWay)).toHaveProperty('disabled', true);
    expect(byId(TID.convModeListen)).toHaveProperty('disabled', true);
    expect(fake.engine(0).startOptions).toMatchObject({ mode: 'listen', direction: 'to-home', speechOutput: false });

    await user.click(byId(TID.convStart));
    expect(byId(TID.convModeTwoWay)).toHaveProperty('disabled', false);
  });

  it('forwards direction and speech changes while running', async () => {
    const { fake, user } = renderScreen({ settings: { speechOutput: true } });
    await user.click(byId(TID.convStart));
    await user.click(byId(TID.convDirectionToHome));
    expect(byId(TID.convDirectionToHome).getAttribute('aria-pressed')).toBe('true');
    expect(byId(TID.convDirectionAuto).getAttribute('aria-pressed')).toBe('false');
    expect(fake.engine(0).argsOf('setDirection')).toEqual([['to-home']]);

    const toggle = byId(TID.convSpeechToggle);
    expect(toggle.getAttribute('aria-label')).toBe('Speak translations');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    await user.click(toggle);
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    expect(fake.engine(0).argsOf('setSpeechOutput')).toEqual([[false]]);
  });

  it('offers Clear when stopped with rows, and clearing empties the list', async () => {
    const { fake, user } = renderScreen();
    await user.click(byId(TID.convStart));
    act(() => {
      fake.engine(0).row();
    });
    expect(queryId(TID.convClear)).toBeNull();
    await user.click(byId(TID.convStart));
    await user.click(byId(TID.convClear));
    expect(screen.queryAllByTestId(TID.convRow)).toHaveLength(0);
    expect(queryId(TID.convClear)).toBeNull();
  });

  it('labels the direction buttons from the configured partner language', () => {
    renderScreen({ settings: { partnerLanguage: 'ko' } });
    expect(byId(TID.convDirectionToPartner).textContent).toBe('EN → KO');
    expect(byId(TID.convDirectionToHome).textContent).toBe('KO → EN');
    expect(byId(TID.convRows).textContent).toContain('Korean');
  });
});
