// @vitest-environment happy-dom
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LanguageConfig } from '../../../src/contracts';
import { GeminiError } from '../../../src/contracts';
import { HOME_LANGUAGE } from '../../../src/config/languages';
import { GEMINI_ERROR_TEXT } from '../../../src/core/messages';
import { TID } from '../../../src/core/testids';
import { SettingsScreen } from '../../../src/features/settings';
import { createFakeServices, deferred, renderWithServices } from './fake-services';

const FAKE_KEY = 'AIzaTESTONLY0000000000000000000000wXyZ';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

function keyStatus() {
  return screen.getByTestId(TID.keyStatus);
}

describe('Settings screen: API key', () => {
  it('shows no key and keeps Save disabled until something is typed', async () => {
    const user = userEvent.setup();
    const { services } = createFakeServices();
    renderWithServices(<SettingsScreen />, services);

    expect(screen.getByTestId(TID.screenSettings)).toBeTruthy();
    expect(keyStatus().dataset.state).toBe('none');
    expect(screen.queryByTestId(TID.keyMasked)).toBeNull();
    const save = screen.getByTestId(TID.keySave) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    const input = screen.getByTestId(TID.keyInput) as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.getAttribute('autocomplete')).toBe('off');
    expect(input.getAttribute('autocapitalize')).toBe('off');
    expect(input.getAttribute('autocorrect')).toBe('off');
    expect(input.getAttribute('spellcheck')).toBe('false');
    expect(screen.getByLabelText('Paste your key')).toBe(input);

    await user.type(input, '   ');
    expect(save.disabled).toBe(true);
    await user.type(input, 'x');
    expect(save.disabled).toBe(false);
  });

  it('saves the trimmed key, tests it at once, and shows it masked', async () => {
    const user = userEvent.setup();
    const pending = deferred();
    const { services, testKey } = createFakeServices({ testKey: () => pending.promise });
    renderWithServices(<SettingsScreen />, services);

    await user.type(screen.getByTestId(TID.keyInput), `  ${FAKE_KEY} `);
    await user.click(screen.getByTestId(TID.keySave));

    expect(services.keyStore.get()).toBe(FAKE_KEY);
    expect(testKey).toHaveBeenCalledTimes(1);
    expect(keyStatus().dataset.state).toBe('testing');
    expect(screen.getByTestId(TID.keyMasked).textContent).toBe('AIza…wXyZ');
    expect(document.body.textContent).not.toContain(FAKE_KEY);
    expect((screen.getByTestId(TID.keyInput) as HTMLInputElement).value).toBe('');

    pending.resolve();
    await waitFor(() => expect(keyStatus().dataset.state).toBe('ok'));
    expect(keyStatus().textContent).toContain('The key works');
    expect(keyStatus().getAttribute('aria-live')).toBe('polite');
  });

  it('saves when Enter is pressed in the key field', async () => {
    const user = userEvent.setup();
    const { services, testKey } = createFakeServices();
    renderWithServices(<SettingsScreen />, services);
    await user.type(screen.getByTestId(TID.keyInput), `${FAKE_KEY}{Enter}`);
    expect(services.keyStore.get()).toBe(FAKE_KEY);
    await waitFor(() => expect(keyStatus().dataset.state).toBe('ok'));
    expect(testKey).toHaveBeenCalledTimes(1);
  });

  it('says clearly that a bad key was rejected', async () => {
    const user = userEvent.setup();
    const { services } = createFakeServices({
      testKey: async () => {
        throw new GeminiError('bad-key', 'API key not valid', { status: 400 });
      },
    });
    renderWithServices(<SettingsScreen />, services);

    await user.type(screen.getByTestId(TID.keyInput), FAKE_KEY);
    await user.click(screen.getByTestId(TID.keySave));

    await waitFor(() => expect(keyStatus().dataset.state).toBe('error'));
    expect(keyStatus().dataset.kind).toBe('bad-key');
    expect(keyStatus().textContent).toBe(GEMINI_ERROR_TEXT['bad-key']);
    expect(keyStatus().textContent).toMatch(/rejected/i);
  });

  it('reports offline instead of blaming the key', async () => {
    const user = userEvent.setup();
    const { services } = createFakeServices({
      key: FAKE_KEY,
      testKey: async () => {
        throw new GeminiError('offline', 'offline');
      },
    });
    renderWithServices(<SettingsScreen />, services);

    expect(keyStatus().dataset.state).toBe('saved');
    await user.click(screen.getByTestId(TID.keyTest));

    await waitFor(() => expect(keyStatus().dataset.state).toBe('error'));
    expect(keyStatus().dataset.kind).toBe('offline');
    expect(keyStatus().textContent).toBe(GEMINI_ERROR_TEXT.offline);
    expect(keyStatus().textContent).not.toMatch(/rejected/i);
  });

  it('does not call the API when the browser is offline', async () => {
    const user = userEvent.setup();
    const { services, testKey } = createFakeServices({ key: FAKE_KEY });
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    renderWithServices(<SettingsScreen />, services);

    await user.click(screen.getByTestId(TID.keyTest));
    expect(keyStatus().dataset.state).toBe('error');
    expect(keyStatus().dataset.kind).toBe('offline');
    expect(testKey).not.toHaveBeenCalled();
  });

  it('treats a network failure while offline as offline', async () => {
    const user = userEvent.setup();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const { services } = createFakeServices({
      key: FAKE_KEY,
      testKey: async () => {
        online.mockReturnValue(false);
        throw new TypeError('Failed to fetch');
      },
    });
    renderWithServices(<SettingsScreen />, services);
    await user.click(screen.getByTestId(TID.keyTest));
    await waitFor(() => expect(keyStatus().dataset.kind).toBe('offline'));
  });

  it('removes the stored key', async () => {
    const user = userEvent.setup();
    const { services } = createFakeServices({ key: FAKE_KEY });
    renderWithServices(<SettingsScreen />, services);

    expect(screen.getByTestId(TID.keyMasked).textContent).toBe('AIza…wXyZ');
    await user.click(screen.getByTestId(TID.keyClear));
    expect(services.keyStore.get()).toBeNull();
    expect(screen.queryByTestId(TID.keyMasked)).toBeNull();
    expect(keyStatus().dataset.state).toBe('none');
  });

  it('forgets an old test result when the key changes elsewhere', async () => {
    const user = userEvent.setup();
    const { services } = createFakeServices({ key: FAKE_KEY });
    renderWithServices(<SettingsScreen />, services);
    await user.click(screen.getByTestId(TID.keyTest));
    await waitFor(() => expect(keyStatus().dataset.state).toBe('ok'));

    act(() => services.keyStore.set('AIzaANOTHERTESTKEY000000000000000abcd'));
    expect(keyStatus().dataset.state).toBe('saved');
    expect(screen.getByTestId(TID.keyMasked).textContent).toBe('AIza…abcd');
  });

  it('in demo mode says no key is needed and writes nothing to localStorage', async () => {
    const user = userEvent.setup();
    const { services } = createFakeServices({ demo: true });
    renderWithServices(<SettingsScreen />, services);

    expect(keyStatus().textContent).toMatch(/no key is needed/i);
    expect(screen.queryByTestId(TID.keyInput)).toBeNull();
    await user.click(screen.getByTestId(TID.settingSpeech));
    await user.selectOptions(screen.getByTestId(TID.settingEngine), 'standard');
    expect(services.settings.get()).toMatchObject({ speechOutput: false, engine: 'standard' });
    expect(localStorage.length).toBe(0);
  });
});

describe('Settings screen: translation and output', () => {
  it('lists every partner language by name and native name and saves the choice', async () => {
    const user = userEvent.setup();
    const { services } = createFakeServices();
    renderWithServices(<SettingsScreen />, services);

    const select = screen.getByTestId(TID.settingPartner) as HTMLSelectElement;
    const options = within(select)
      .getAllByRole('option')
      .map((option) => option.textContent);
    expect(options).toEqual(['Japanese (日本語)', 'Korean (한국어)']);
    expect(select.value).toBe('ja');
    expect(screen.getByLabelText('Partner language')).toBe(select);

    await user.selectOptions(select, 'ko');
    expect(services.settings.get().partnerLanguage).toBe('ko');
    expect(select.value).toBe('ko');
  });

  it('sets the default register and the engine', async () => {
    const user = userEvent.setup();
    const { services } = createFakeServices();
    renderWithServices(<SettingsScreen />, services);

    const register = screen.getByTestId(TID.settingRegister) as HTMLSelectElement;
    expect(register.value).toBe('polite');
    expect(within(register).getAllByRole('option').map((o) => o.textContent)).toEqual(['Casual', 'Polite', 'Formal']);
    await user.selectOptions(register, 'formal');
    expect(services.settings.get().register).toBe('formal');

    const engine = screen.getByTestId(TID.settingEngine) as HTMLSelectElement;
    expect(engine.value).toBe('standard'); // the default: see DECISIONS.md, D-022
    expect(within(engine).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Standard (recommended)',
      'Live, with automatic fallback',
      'Live only',
    ]);
    await user.selectOptions(engine, 'live');
    expect(services.settings.get().engine).toBe('live');
    expect(screen.getByLabelText('Conversation engine')).toBe(engine);
  });

  it('toggles speech output and readings with switches labelled by the reading system', async () => {
    const user = userEvent.setup();
    const { services } = createFakeServices();
    renderWithServices(<SettingsScreen />, services);

    const speech = screen.getByTestId(TID.settingSpeech);
    expect(speech.getAttribute('role')).toBe('switch');
    expect(speech.getAttribute('aria-checked')).toBe('true');
    await user.click(speech);
    expect(speech.getAttribute('aria-checked')).toBe('false');
    expect(services.settings.get().speechOutput).toBe(false);

    const readings = screen.getByTestId(TID.settingReadings);
    expect(screen.getByLabelText('Show romaji')).toBe(readings);
    expect(readings.getAttribute('aria-checked')).toBe('false');
    await user.click(screen.getByText('Show romaji'));
    expect(readings.getAttribute('aria-checked')).toBe('true');
    expect(services.settings.get().showReadings).toBe(true);

    await user.selectOptions(screen.getByTestId(TID.settingPartner), 'ko');
    expect(screen.getByLabelText('Show romanization')).toBe(readings);
  });

  it('hides the readings switch for a partner language without a reading system', () => {
    const latin: LanguageConfig = {
      ...HOME_LANGUAGE,
      code: 'xx',
      name: 'Testish',
      nativeName: 'Testish',
      reading: null,
    };
    const { services } = createFakeServices({ partners: [latin] });
    renderWithServices(<SettingsScreen />, services);
    expect(screen.queryByTestId(TID.settingReadings)).toBeNull();
    expect(screen.getByTestId(TID.settingSpeech)).toBeTruthy();
  });

  it('shows the build id, falling back to dev', () => {
    const { services } = createFakeServices();
    renderWithServices(<SettingsScreen />, services);
    expect(screen.getByTestId(TID.appVersion).textContent).toBe('dev');
    cleanup();

    vi.stubEnv('VITE_BUILD_ID', 'abc1234');
    renderWithServices(<SettingsScreen />, services);
    expect(screen.getByTestId(TID.appVersion).textContent).toBe('abc1234');
  });

  it('uses real buttons with types for every action', () => {
    const { services } = createFakeServices({ key: FAKE_KEY });
    const { container } = renderWithServices(<SettingsScreen />, services);
    for (const button of container.querySelectorAll('button')) {
      expect(button.getAttribute('type')).toBe('button');
    }
    for (const control of container.querySelectorAll('input, select, button[role="switch"]')) {
      expect(control.id).not.toBe('');
      expect(container.querySelector(`label[for="${CSS.escape(control.id)}"]`)).not.toBeNull();
    }
  });
});
