import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { GeminiErrorKind } from '../../contracts';
import { GeminiError } from '../../contracts';
import { GEMINI_ERROR_TEXT } from '../../core/messages';
import { useApiKey, useServices } from '../../core/services';
import { TID } from '../../core/testids';
import { maskKey } from './stores';

export type KeyState = 'none' | 'saved' | 'testing' | 'ok' | 'error';

/** The outcome of the last test, tied to the key it was for so a changed key resets it. */
interface Status {
  key: string;
  state: 'testing' | 'ok' | 'error';
  kind?: GeminiErrorKind;
}

function isOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function statusText(state: KeyState, kind: GeminiErrorKind | undefined): string {
  switch (state) {
    case 'none':
      return 'No key saved yet.';
    case 'saved':
      return 'Key saved. Tap Test to check that it works.';
    case 'testing':
      return 'Testing the key…';
    case 'ok':
      return 'The key works.';
    case 'error':
      return GEMINI_ERROR_TEXT[kind ?? 'unknown'];
  }
}

const STATUS_CLASS: Record<KeyState, string> = {
  none: 'settings-status muted small',
  saved: 'settings-status muted small',
  testing: 'banner settings-status',
  ok: 'banner banner-ok settings-status',
  error: 'banner banner-error settings-status',
};

export function KeySection() {
  const services = useServices();
  const apiKey = useApiKey();
  const inputId = useId();
  const helpId = useId();
  const [draft, setDraft] = useState('');
  const [status, setStatus] = useState<Status | null>(null);
  const testRef = useRef<{ seq: number; controller: AbortController | null }>({ seq: 0, controller: null });

  // A key changed elsewhere (removed, another tab) makes an old result meaningless.
  const current = status && apiKey !== null && status.key === apiKey ? status : null;
  const state: KeyState = current ? current.state : apiKey ? 'saved' : 'none';

  const cancelTest = useCallback(() => {
    testRef.current.seq += 1;
    testRef.current.controller?.abort();
    testRef.current.controller = null;
  }, []);

  useEffect(() => cancelTest, [cancelTest]);

  const runTest = useCallback(async () => {
    const key = services.keyStore.get();
    cancelTest();
    if (!key) {
      setStatus(null);
      return;
    }
    const seq = testRef.current.seq;
    const controller = new AbortController();
    testRef.current.controller = controller;
    if (isOffline()) {
      setStatus({ key, state: 'error', kind: 'offline' });
      return;
    }
    setStatus({ key, state: 'testing' });
    try {
      await services.gemini().testKey(controller.signal);
      if (testRef.current.seq === seq) setStatus({ key, state: 'ok' });
    } catch (error) {
      if (testRef.current.seq !== seq) return;
      let kind: GeminiErrorKind = error instanceof GeminiError ? error.kind : 'unknown';
      // Never blame the key for a missing network.
      if (isOffline() && kind !== 'bad-key') kind = 'offline';
      setStatus({ key, state: 'error', kind });
    } finally {
      if (testRef.current.controller === controller) testRef.current.controller = null;
    }
  }, [services, cancelTest]);

  const save = () => {
    const trimmed = draft.trim();
    if (!trimmed || services.demo) return;
    services.keyStore.set(trimmed);
    setDraft('');
    void runTest();
  };

  const remove = () => {
    cancelTest();
    services.keyStore.clear();
    setStatus(null);
  };

  if (services.demo) {
    return (
      <section className="card stack-sm" aria-labelledby={`${inputId}-heading`}>
        <h2 id={`${inputId}-heading`}>Gemini API key</h2>
        <div className="banner banner-info" data-testid={TID.keyStatus} data-state={state} aria-live="polite">
          Demo mode uses built-in sample answers, so no key is needed and nothing is sent anywhere.
        </div>
      </section>
    );
  }

  return (
    <section className="card stack-sm" aria-labelledby={`${inputId}-heading`}>
      <h2 id={`${inputId}-heading`}>Gemini API key</h2>

      {apiKey && (
        <div className="settings-key-row">
          <p className="settings-key-masked">
            <span className="sr-only">Saved key: </span>
            <span data-testid={TID.keyMasked}>{maskKey(apiKey)}</span>
          </p>
          <div className="settings-key-actions">
            <button
              type="button"
              className="btn"
              data-testid={TID.keyTest}
              disabled={state === 'testing'}
              onClick={() => void runTest()}
            >
              Test
            </button>
            <button type="button" className="btn btn-danger" data-testid={TID.keyClear} onClick={remove}>
              Remove
            </button>
          </div>
        </div>
      )}

      <div
        className={STATUS_CLASS[state]}
        data-testid={TID.keyStatus}
        data-state={state}
        data-kind={state === 'error' ? (current?.kind ?? 'unknown') : undefined}
        role="status"
        aria-live="polite"
      >
        {state === 'testing' && <span className="spinner" aria-hidden="true" />}
        <span>{statusText(state, current?.kind)}</span>
      </div>

      <div className="field">
        <label htmlFor={inputId} className="small">
          {apiKey ? 'Replace the key' : 'Paste your key'}
        </label>
        <div className="settings-key-entry">
          <input
            id={inputId}
            className="input"
            data-testid={TID.keyInput}
            type="password"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="done"
            aria-describedby={helpId}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                save();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary"
            data-testid={TID.keySave}
            disabled={draft.trim() === ''}
            onClick={save}
          >
            Save
          </button>
        </div>
      </div>

      <div id={helpId} className="stack-sm">
        <p className="muted small">
          Get a key from Google AI Studio: sign in with a Google account, open “Get API key” and create one.
        </p>
        <p className="muted small">
          The key is stored only in this browser on this device, and is sent only to Google’s Gemini API.
        </p>
      </div>
    </section>
  );
}
