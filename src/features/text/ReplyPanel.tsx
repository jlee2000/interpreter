import { useId, useSyncExternalStore, type ReactNode } from 'react';
import type { Register } from '../../contracts';
import { usePartner, useServices } from '../../core/services';
import { TID } from '../../core/testids';
import { ErrorBanner, InlineError } from './ErrorBanner';
import type { Async, ReplyController, ReplyResultView, ReplyState } from './reply-controller';

const REGISTERS: { value: Register; label: string; testId: string }[] = [
  { value: 'casual', label: 'Casual', testId: TID.replyRegisterCasual },
  { value: 'polite', label: 'Polite', testId: TID.replyRegisterPolite },
  { value: 'formal', label: 'Formal', testId: TID.replyRegisterFormal },
];

interface ReplyPanelProps {
  controller: ReplyController;
  active: boolean;
  canSubmit: boolean;
}

export function ReplyPanel({ controller, active, canSubmit }: ReplyPanelProps) {
  const state = useSyncExternalStore(controller.store.subscribe, controller.store.get);
  const partner = usePartner();
  const { home } = useServices();
  const inputId = useId();
  const registerLabelId = useId();
  const submitDisabled = !canSubmit || state.busy || !state.english.trim();
  const count = state.context?.messages.length ?? 0;

  return (
    <div className="stack">
      <div className="card stack-sm">
        {state.context && (
          <div className="text-context" data-testid={TID.replyContext}>
            <span className="small grow text-context-text">
              Using the thread from Read ({count} {count === 1 ? 'message' : 'messages'})
            </span>
            <button
              type="button"
              className="btn btn-icon btn-ghost"
              data-testid={TID.replyContextClear}
              aria-label="Stop using the thread from Read"
              onClick={() => controller.setContext(null)}
            >
              <span aria-hidden="true">×</span>
            </button>
          </div>
        )}
        <label htmlFor={inputId} className="label">
          Your reply in {home.name}
        </label>
        <textarea
          id={inputId}
          className="textarea"
          data-testid={TID.replyInput}
          lang={home.code}
          rows={4}
          value={state.english}
          placeholder={`Type your reply in ${home.name}`}
          onChange={(event) => controller.setEnglish(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !submitDisabled) {
              event.preventDefault();
              void controller.submit();
            }
          }}
        />
        <div className="field">
          <span className="label" id={registerLabelId}>
            Register
          </span>
          <div className="segmented" role="group" aria-labelledby={registerLabelId}>
            {REGISTERS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={state.register === option.value}
                data-testid={option.testId}
                onClick={() => controller.setRegister(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <button
        type="button"
        className="btn btn-primary btn-block"
        data-testid={TID.replySubmit}
        disabled={submitDisabled}
        onClick={() => void controller.submit()}
      >
        Write reply
      </button>

      <div className="stack-sm" aria-live="polite">
        {state.busy && (
          <div className="card row text-busy" data-testid={TID.replyBusy}>
            <span className="spinner" aria-hidden="true" />
            <span className="grow">Writing in {partner.name}…</span>
            <button type="button" className="btn" onClick={() => controller.cancel()}>
              Cancel
            </button>
          </div>
        )}
        {active && state.error && <ErrorBanner error={state.error} />}
      </div>

      {state.result && (
        <ReplyResultSection
          state={state}
          result={state.result}
          homeCode={home.code}
          controller={controller}
          canSubmit={canSubmit}
        />
      )}
    </div>
  );
}

function ReplyResultSection({
  state,
  result,
  homeCode,
  controller,
  canSubmit,
}: {
  state: ReplyState;
  result: ReplyResultView;
  homeCode: string;
  controller: ReplyController;
  canSubmit: boolean;
}) {
  const readingLabelId = useId();
  const readingSystem = result.partner.reading;
  const { main } = result;
  return (
    <div className="stack" data-testid={TID.replyResult}>
      <div className="card stack-sm">
        <p className="label">Reply in {result.partner.name}</p>
        <p className="prose text-reply-text" lang={result.partner.code} data-testid={TID.replyText}>
          {main.text}
        </p>
        {readingSystem && state.showReading && (
          <div aria-live="polite">
            <Background
              value={main.reading}
              loadingText={`Loading ${readingSystem.name}…`}
              onRetry={() => controller.retryReading()}
              render={(reading) =>
                reading ? (
                  <p className="prose muted text-reply-reading" data-testid={TID.replyReading}>
                    {reading}
                  </p>
                ) : null
              }
            />
          </div>
        )}
        <div className="row-wrap spread">
          <button
            type="button"
            className="btn btn-primary"
            data-testid={TID.replyCopy}
            data-copied={state.copied ? 'true' : undefined}
            onClick={() => void controller.copy()}
          >
            {state.copied ? 'Copied' : 'Copy'}
          </button>
          {readingSystem && (
            <div className="row text-reading-toggle">
              <span id={readingLabelId} className="small">
                {readingSystem.name}
              </span>
              <button
                type="button"
                role="switch"
                className="switch"
                aria-checked={state.showReading}
                aria-labelledby={readingLabelId}
                data-testid={TID.replyReadingToggle}
                onClick={() => controller.setShowReading(!state.showReading)}
              />
            </div>
          )}
        </div>
        {state.copyFailed && (
          <p className="small text-inline-error" role="status">
            Copy did not work here. Select the text and copy it.
          </p>
        )}
      </div>

      <div className="card stack-sm" aria-live="polite">
        <p className="label">What this says, translated back independently</p>
        <Background
          value={main.back}
          loadingTestId={TID.replyBackBusy}
          loadingText="Translating back…"
          onRetry={() => controller.retryBack(main.key)}
          render={(back) => (
            <p className="prose" lang={homeCode} data-testid={TID.replyBackTranslation}>
              {back}
            </p>
          )}
        />
      </div>

      <div className="stack-sm">
        <button
          type="button"
          className="btn btn-block"
          data-testid={TID.replyAlternatives}
          disabled={!canSubmit || result.alternativesBusy}
          onClick={() => void controller.requestAlternatives()}
        >
          Alternatives
        </button>
        <div aria-live="polite">
          {result.alternativesBusy && (
            <p className="row small muted">
              <span className="spinner" aria-hidden="true" />
              Finding other phrasings…
            </p>
          )}
          {!result.alternativesBusy && result.alternativesLoaded && result.alternatives.length === 0 && (
            <p className="small muted">No other phrasings came back.</p>
          )}
        </div>
        {result.alternatives.length > 0 && (
          <ul className="text-alts" aria-label="Other phrasings">
            {result.alternatives.map((alt) => (
              <li key={alt.key} className="text-alt-item">
                <button
                  type="button"
                  className="text-alt"
                  data-testid={TID.replyAlternative}
                  onClick={() => controller.promote(alt.key)}
                >
                  <span className="prose text-alt-text" lang={result.partner.code}>
                    {alt.text}
                  </span>
                  <span className="prose small muted text-alt-back" lang={homeCode}>
                    {alt.back.status === 'done'
                      ? alt.back.value
                      : alt.back.status === 'error'
                        ? 'The back-translation failed.'
                        : 'Translating back…'}
                  </span>
                  <span className="tiny text-alt-use">Use this</span>
                </button>
                {alt.back.status === 'error' && (
                  <InlineError error={alt.back.error} onRetry={() => controller.retryBack(alt.key)} />
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** Shows a background value: a spinner while loading, an inline error with Retry, or the value. */
function Background({
  value,
  loadingText,
  loadingTestId,
  onRetry,
  render,
}: {
  value: Async<string>;
  loadingText: string;
  loadingTestId?: string;
  onRetry: () => void;
  render: (value: string) => ReactNode;
}) {
  switch (value.status) {
    case 'idle':
      return null;
    case 'loading':
      return (
        <p className="row small muted" data-testid={loadingTestId}>
          <span className="spinner" aria-hidden="true" />
          {loadingText}
        </p>
      );
    case 'error':
      return <InlineError error={value.error} onRetry={onRetry} />;
    case 'done':
      return <>{render(value.value)}</>;
  }
}
