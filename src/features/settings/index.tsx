import { useId } from 'react';
import type { EngineChoice, Register } from '../../contracts';
import { usePartner, useServices, useSettings } from '../../core/services';
import { TID } from '../../core/testids';
import { KeySection } from './KeySection';
import './settings.css';

const REGISTER_OPTIONS: Array<{ value: Register; label: string }> = [
  { value: 'casual', label: 'Casual' },
  { value: 'polite', label: 'Polite' },
  { value: 'formal', label: 'Formal' },
];

const ENGINE_OPTIONS: Array<{ value: EngineChoice; label: string; help: string }> = [
  {
    value: 'standard',
    label: 'Standard (recommended)',
    help: 'Waits for each pause, then translates what was said. The most accurate engine in testing.',
  },
  {
    value: 'auto',
    label: 'Live, with automatic fallback',
    help: 'Shows captions while a person is still speaking. Less accurate in testing, and it can fall behind. Switches to Standard if Live cannot start.',
  },
  {
    value: 'live',
    label: 'Live only',
    help: 'The same streaming engine, without the fallback: if Live cannot start, the conversation stops.',
  },
];

/** `import.meta.env.VITE_BUILD_ID` is set by the build; local runs show `dev`. */
function buildId(): string {
  const value: unknown = import.meta.env.VITE_BUILD_ID;
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : 'dev';
}

export function SettingsScreen() {
  const services = useServices();
  const settings = useSettings();
  const partner = usePartner();
  const id = useId();
  const engineHelp = ENGINE_OPTIONS.find((option) => option.value === settings.engine)?.help ?? '';
  const partnerNames = services.partners.map((language) => language.name).join(' or ');

  return (
    <section className="screen settings" data-testid={TID.screenSettings}>
      <header className="screen-header">
        <h1>Settings</h1>
      </header>
      <div className="screen-body">
        <div className="stack">
          <KeySection />

          <section className="card stack" aria-labelledby={`${id}-translation`}>
            <h2 id={`${id}-translation`}>Translation</h2>

            <div className="field">
              <label htmlFor={`${id}-partner`}>Partner language</label>
              <select
                id={`${id}-partner`}
                className="select"
                data-testid={TID.settingPartner}
                aria-describedby={`${id}-partner-help`}
                value={settings.partnerLanguage}
                onChange={(event) => services.settings.set({ partnerLanguage: event.target.value })}
              >
                {services.partners.map((language) => (
                  <option key={language.code} value={language.code}>
                    {language.nativeName && language.nativeName !== language.name
                      ? `${language.name} (${language.nativeName})`
                      : language.name}
                  </option>
                ))}
              </select>
              <p id={`${id}-partner-help`} className="muted small">
                The language of the person you are talking or writing to.
              </p>
            </div>

            <div className="field">
              <label htmlFor={`${id}-register`}>Default register</label>
              <select
                id={`${id}-register`}
                className="select"
                data-testid={TID.settingRegister}
                aria-describedby={`${id}-register-help`}
                value={settings.register}
                onChange={(event) => services.settings.set({ register: event.target.value as Register })}
              >
                {REGISTER_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p id={`${id}-register-help`} className="muted small">
                How formal replies are, unless you pick another register on the Reply screen.
              </p>
            </div>

            <div className="field">
              <label htmlFor={`${id}-engine`}>Conversation engine</label>
              <select
                id={`${id}-engine`}
                className="select"
                data-testid={TID.settingEngine}
                aria-describedby={`${id}-engine-help`}
                value={settings.engine}
                onChange={(event) => services.settings.set({ engine: event.target.value as EngineChoice })}
              >
                {ENGINE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p id={`${id}-engine-help`} className="muted small">
                {engineHelp}
              </p>
            </div>
          </section>

          <section className="card stack-sm" aria-labelledby={`${id}-output`}>
            <h2 id={`${id}-output`}>Output</h2>

            <div className="settings-switch-row">
              <div className="grow">
                <label htmlFor={`${id}-speech`}>Speak translations</label>
                <p id={`${id}-speech-help`} className="muted small">
                  Read each translation aloud during a conversation.
                </p>
              </div>
              <button
                id={`${id}-speech`}
                type="button"
                className="switch"
                role="switch"
                aria-checked={settings.speechOutput}
                aria-describedby={`${id}-speech-help`}
                data-testid={TID.settingSpeech}
                onClick={() => services.settings.set({ speechOutput: !settings.speechOutput })}
              />
            </div>

            {partner.reading && (
              <div className="settings-switch-row">
                <div className="grow">
                  <label htmlFor={`${id}-readings`}>Show {partner.reading.name.toLowerCase()}</label>
                  <p id={`${id}-readings-help`} className="muted small">
                    Add the {partner.reading.name.toLowerCase()} reading under {partner.name} text.
                  </p>
                </div>
                <button
                  id={`${id}-readings`}
                  type="button"
                  className="switch"
                  role="switch"
                  aria-checked={settings.showReadings}
                  aria-describedby={`${id}-readings-help`}
                  data-testid={TID.settingReadings}
                  onClick={() => services.settings.set({ showReadings: !settings.showReadings })}
                />
              </div>
            )}
          </section>

          <section className="card stack-sm" aria-labelledby={`${id}-about`}>
            <h2 id={`${id}-about`}>About</h2>
            <p className="small">
              A personal translator for live conversation and chat text, between {services.home.name} and{' '}
              {partnerNames}. It runs in this browser and talks to Gemini with your own key; there is no server.
            </p>
            {services.demo && <p className="small muted">Demo mode: sample data and no network.</p>}
            <p className="muted small">
              Build <span data-testid={TID.appVersion}>{buildId()}</span>
            </p>
          </section>
        </div>
      </div>
    </section>
  );
}
