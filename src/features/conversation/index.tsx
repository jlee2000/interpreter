import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Direction } from '../../contracts';
import { MIC_ERROR_TEXT } from '../../core/messages';
import { NoKeyNotice } from '../../core/NoKeyNotice';
import { useApiKey, useServices, useSettings } from '../../core/services';
import { TID } from '../../core/testids';
import { createConversationController, FALLBACK_MESSAGE, plannedEngine } from './controller';
import { CloseIcon, MicIcon, SpeakerIcon, StopIcon } from './icons';
import { RowList } from './RowList';
import { directionLabel, latestToPartner, STATUS_TEXT } from './rows';
import { ShowView } from './ShowView';
import './conversation.css';

/**
 * Conversation: live two-way interpreting, or one-way Listen captions.
 * One controller lives as long as the screen; the shell keeps the screen mounted while other tabs
 * are shown, so a conversation keeps running in the background.
 */
export function ConversationScreen() {
  const services = useServices();
  const [controller] = useState(() => createConversationController(services));
  useEffect(() => controller.attach(), [controller]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const settings = useSettings();
  const apiKey = useApiKey();
  const [showOpen, setShowOpen] = useState(false);
  const showButtonRef = useRef<HTMLButtonElement>(null);

  const { home } = services;
  const { partner, running, error } = state;
  const listen = state.mode === 'listen';
  const engine = state.engineKind ?? plannedEngine(settings.engine);
  const showRow = useMemo(() => latestToPartner(state.rows, partner.code), [state.rows, partner.code]);
  const noKey = !services.demo && apiKey === null;
  // A refused microphone gets the longer explanation. When the engine's message is already part
  // of it, show the explanation alone rather than repeat the sentence.
  const micHelp =
    error?.kind === 'mic' && error.micError === 'permission-denied' ? MIC_ERROR_TEXT['permission-denied'] : null;
  const errorLines = !error
    ? []
    : micHelp && micHelp.includes(error.message.trim())
      ? [micHelp]
      : micHelp
        ? [error.message, micHelp]
        : [error.message];

  // Start must call the controller synchronously inside the tap: iPhone Safari unlocks audio
  // and the microphone only there.
  const onStartStop = () => {
    if (controller.getSnapshot().running) void controller.stop();
    else void controller.start();
  };

  const closeShow = useCallback(() => {
    setShowOpen(false);
    showButtonRef.current?.focus();
  }, []);

  const directions: Array<{ value: Direction; label: string; testId: string }> = [
    { value: 'auto', label: 'Auto', testId: TID.convDirectionAuto },
    { value: 'to-partner', label: directionLabel(home.code, partner.code), testId: TID.convDirectionToPartner },
    { value: 'to-home', label: directionLabel(partner.code, home.code), testId: TID.convDirectionToHome },
  ];

  const hasNotices = noKey || state.fellBack || error !== null || state.notice !== null;

  return (
    <section className="screen conv" data-testid={TID.screenConversation} aria-label="Conversation">
      <header className="screen-header conv-header">
        <div className="segmented conv-mode" role="group" aria-label="Mode">
          <button
            type="button"
            data-testid={TID.convModeTwoWay}
            aria-pressed={!listen}
            disabled={running}
            onClick={() => controller.setMode('two-way')}
          >
            Two-way
          </button>
          <button
            type="button"
            data-testid={TID.convModeListen}
            aria-pressed={listen}
            disabled={running}
            onClick={() => controller.setMode('listen')}
          >
            Listen
          </button>
        </div>
        <span
          className={`chip conv-engine-badge${running ? ' chip-accent' : ''}`}
          data-testid={TID.convEngineBadge}
          data-engine={engine}
        >
          <span className="sr-only">Engine: </span>
          {engine === 'live' ? 'Live' : 'Standard'}
        </span>
        <button
          type="button"
          className="btn btn-icon conv-speech-toggle"
          data-testid={TID.convSpeechToggle}
          aria-pressed={state.speechOutput}
          aria-label="Speak translations"
          onClick={() => controller.setSpeechOutput(!controller.getSnapshot().speechOutput)}
        >
          <SpeakerIcon on={state.speechOutput} />
        </button>
      </header>

      {hasNotices && (
        <div className="conv-notices stack-sm">
          {noKey && <NoKeyNotice />}
          {state.fellBack && (
            <div className="banner banner-warn" role="status" data-testid={TID.convFallbackBanner}>
              <p className="prose">{FALLBACK_MESSAGE}</p>
            </div>
          )}
          {error && (
            <div
              className="banner banner-error"
              role="alert"
              data-testid={TID.convError}
              data-kind={error.kind}
              data-gemini-error={error.geminiError}
              data-mic-error={error.micError}
            >
              <div className="grow stack-sm">
                {errorLines.map((line) => (
                  <p key={line} className="prose">
                    {line}
                  </p>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-icon conv-dismiss"
                aria-label="Dismiss error"
                onClick={() => controller.dismissError()}
              >
                <CloseIcon />
              </button>
            </div>
          )}
          {state.notice && (
            <div className="banner banner-info" role="status" data-testid={TID.convNotice}>
              <p className="prose grow">{state.notice}</p>
              <button
                type="button"
                className="btn btn-ghost btn-icon conv-dismiss"
                aria-label="Dismiss notice"
                onClick={() => controller.dismissNotice()}
              >
                <CloseIcon />
              </button>
            </div>
          )}
        </div>
      )}

      <RowList
        rows={state.rows}
        partnerCode={partner.code}
        showReadings={settings.showReadings}
        empty={
          <div className="conv-empty stack-sm">
            <p className="prose">
              <strong>Two-way:</strong> each of you speaks your own language; the app shows and speaks the
              translation.
            </p>
            <p className="prose">
              <strong>Listen:</strong> captions from {partner.name} into {home.name}, for announcements or a call on
              a speaker.
            </p>
          </div>
        }
      />

      <footer className="screen-footer conv-controls">
        {listen ? (
          <p className="tiny muted prose conv-hint">
            {directionLabel(partner.code, home.code)} captions. Turn on speech to hear them in headphones.
          </p>
        ) : (
          <div className="stack-sm conv-directions">
            <div className="segmented" role="group" aria-label="Direction">
              {directions.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  data-testid={item.testId}
                  aria-pressed={state.direction === item.value}
                  onClick={() => controller.setDirection(item.value)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <p className="tiny muted prose conv-hint">Forcing a direction helps in noisy rooms.</p>
          </div>
        )}

        <div className="conv-control-row">
          <div className="conv-slot conv-slot-start">
            {running && state.engineKind === 'standard' && (
              <button type="button" className="btn" data-testid={TID.convEndTurn} onClick={() => controller.endTurn()}>
                End turn
              </button>
            )}
            {!running && state.rows.length > 0 && (
              <button type="button" className="btn btn-ghost" data-testid={TID.convClear} onClick={() => controller.clear()}>
                Clear
              </button>
            )}
          </div>

          <div className="conv-main">
            <button
              type="button"
              className="conv-start"
              data-testid={TID.convStart}
              data-status={running ? state.status : 'idle'}
              aria-pressed={running}
              onClick={onStartStop}
            >
              {running ? <StopIcon /> : <MicIcon />}
              <span>{running ? 'Stop' : 'Start'}</span>
            </button>
            <span className="conv-status" data-testid={TID.convStatus} data-running={running} aria-live="polite">
              {STATUS_TEXT[running ? state.status : 'idle']}
            </span>
          </div>

          <div className="conv-slot conv-slot-end">
            <button
              ref={showButtonRef}
              type="button"
              className="btn"
              data-testid={TID.convShow}
              disabled={showRow === null}
              onClick={() => setShowOpen(true)}
            >
              Show
            </button>
          </div>
        </div>
      </footer>

      {showOpen && (
        <ShowView row={showRow} partner={partner} showReading={settings.showReadings} onClose={closeShow} />
      )}
    </section>
  );
}
