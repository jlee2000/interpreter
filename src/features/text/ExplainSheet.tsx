import { useEffect, useId, useRef, useSyncExternalStore } from 'react';
import { useServices } from '../../core/services';
import { TID } from '../../core/testids';
import { ErrorBanner } from './ErrorBanner';
import type { ExplainView, ReadController } from './read-controller';

/** Word-by-word gloss of one message, as a bottom sheet. Mounted only while open. */
export function ExplainSheet({ controller }: { controller: ReadController }) {
  const state = useSyncExternalStore(controller.store.subscribe, controller.store.get);
  const explain = state.explain;
  const message = explain ? state.result?.data.messages[explain.index] : undefined;
  if (!explain || !message || !state.result) return null;
  return (
    <Sheet
      key={`${state.result.id}:${explain.index}`}
      explain={explain}
      original={message.original}
      lang={state.result.partner.code}
      onClose={controller.closeExplain}
    />
  );
}

function Sheet({
  explain,
  original,
  lang,
  onClose,
}: {
  explain: ExplainView;
  original: string;
  lang: string;
  onClose: () => void;
}) {
  const { home } = useServices();
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);

  // Move focus into the sheet, close on Escape, and give focus back to the message afterwards.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, [onClose]);

  return (
    <div
      className="overlay text-explain-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="sheet stack" role="dialog" aria-modal="true" aria-labelledby={titleId} data-testid={TID.explainSheet}>
        <div className="row spread">
          <h2 id={titleId}>Word by word</h2>
          <button ref={closeRef} type="button" className="btn" data-testid={TID.explainClose} onClick={onClose}>
            Close
          </button>
        </div>
        <p className="prose text-explain-original" lang={lang}>
          {original}
        </p>
        <div aria-live="polite" className="stack-sm">
          {explain.status === 'loading' && (
            <p className="row small muted">
              <span className="spinner" aria-hidden="true" />
              Explaining…
            </p>
          )}
          {explain.status === 'error' && explain.error && <ErrorBanner error={explain.error} />}
        </div>
        {explain.status === 'done' &&
          (explain.items.length > 0 ? (
            <ul className="text-gloss">
              {explain.items.map((item, index) => (
                <li key={index} className="text-gloss-item" data-testid={TID.explainItem}>
                  <span className="prose text-gloss-surface" lang={lang}>
                    {item.surface}
                  </span>
                  {item.reading && <span className="prose small muted text-gloss-reading">{item.reading}</span>}
                  <span className="prose text-gloss-meaning" lang={home.code}>{item.meaning}</span>
                  {item.note && <span className="prose tiny muted text-gloss-note" lang={home.code}>{item.note}</span>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted small">No breakdown came back for this message.</p>
          ))}
      </div>
    </div>
  );
}
