import { useEffect, useRef } from 'react';
import type { ConversationRow, LanguageConfig } from '../../contracts';
import { TID } from '../../core/testids';
import { CloseIcon } from './icons';

interface ShowViewProps {
  /** The newest row translated into the partner language, or null. Updates live. */
  row: ConversationRow | null;
  partner: LanguageConfig;
  showReading: boolean;
  onClose(): void;
}

/** "Show to the other person": the partner-language text, large enough to read at arm's length. */
export function ShowView({ row, partner, showReading, onClose }: ShowViewProps) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const reading = showReading && row?.reading ? row.reading : null;

  return (
    <div
      className="fullscreen conv-show-view"
      data-testid={TID.convShowView}
      role="dialog"
      aria-modal="true"
      aria-label={`Shown in ${partner.name}`}
    >
      <div className="conv-show-top">
        <span className="label" lang={partner.code}>
          {partner.nativeName}
        </span>
        <button
          ref={closeRef}
          type="button"
          className="btn conv-show-close"
          data-testid={TID.convShowClose}
          onClick={onClose}
        >
          <CloseIcon />
          Close
        </button>
      </div>
      <div className="conv-show-body">
        <div className="conv-show-content">
          {row ? (
            <>
              <p className="conv-show-text prose" data-testid={TID.convShowText} lang={row.targetLanguage}>
                {row.translation}
              </p>
              {reading && (
                <p className="conv-show-reading prose" lang={`${partner.code}-Latn`}>
                  {reading}
                </p>
              )}
              <p className="conv-show-original prose" lang={row.sourceLanguage}>
                {row.original}
              </p>
            </>
          ) : (
            <p className="muted">Nothing translated into {partner.name} yet.</p>
          )}
        </div>
      </div>
    </div>
  );
}
